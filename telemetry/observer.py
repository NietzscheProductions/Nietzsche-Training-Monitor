# Optional read-only observer of the pinned trainer's actual console output.
# Writes only the dedicated private telemetry record; no changes to trainer, checkpoints or grading.
import time, threading, re, json, io, math
from datetime import datetime, timezone

class LiveTelemetry:
    def __init__(self, files, file_id, parent_id, version, epoch_start, epoch_end, device="CPU"):
        self.files, self.file_id = files, file_id
        self.lock = threading.Lock()
        self.start = time.monotonic()
        self.job = __import__('uuid').uuid4().hex
        self.sample = {"schema":1, "status":"training", "version":version, "run_id":self.job,
                       "epoch_start":epoch_start,"epoch_end":epoch_end,"device":device}
        self.closed = threading.Event()
        self.enabled = False
        self.thread = None
        try:
            m=files.get(fileId=file_id,fields="id,name,parents,shared,trashed").execute(num_retries=0)
            if m.get("id")==file_id and m.get("name")=="Nietzsche_live_telemetry.json" and m.get("parents")==[parent_id] and m.get("shared") is False and m.get("trashed") is False:
                self.enabled=True
        except Exception: pass
        if not self.enabled: print("Live monitor unavailable. Training safeguards remain unchanged.")
        try:
            import psutil
            self.psutil=psutil
            psutil.cpu_percent(interval=None)
        except ImportError: self.psutil=None

    def observe(self,line):
        with self.lock:
            m=re.fullmatch(r"Training global epoch (\d+)",line.strip())
            if m:
                self.sample.update(epoch=int(m.group(1)),status="training")
                for k in ("step","steps","train_loss","steps_per_second"): self.sample.pop(k,None)
                self.previous_step=None
            m=re.fullmatch(r"epoch (\d+) step (\d+) / (\d+) mean loss ([0-9.eE+-]+)",line.strip())
            if m:
                step,total,loss=int(m.group(2)),int(m.group(3)),float(m.group(4))
                now=time.monotonic()
                prev=getattr(self,"previous_step",None)
                if prev and step>prev[0] and now>prev[1]: self.sample["steps_per_second"]=(step-prev[0])/(now-prev[1])
                self.previous_step=(step,now)
                if 0<step<=total and math.isfinite(loss):
                    self.sample.update(step=step,steps=total,train_loss=loss)
            m=re.fullmatch(r"Saved weights for (\d+)",line.strip())
            if m: self.sample["last_saved_epoch"]=int(m.group(1))
            if line.startswith("Training stopped after ten epochs."):
                self.sample["status"]="evaluating"
            m=re.match(r"Eval (\d+) ",line)
            if m: self.sample["last_evaluated_epoch"]=int(m.group(1))

    def publish(self):
        if not self.enabled: return
        try:
            from googleapiclient.http import MediaIoBaseUpload
            with self.lock: record=dict(self.sample)
            record["updated_at"]=datetime.now(timezone.utc).isoformat()
            record["elapsed_seconds"]=round(time.monotonic()-self.start,1)
            if self.psutil:
                record["cpu_percent"]=self.psutil.cpu_percent(interval=None)
                record["ram_percent"]=self.psutil.virtual_memory().percent
            blob=json.dumps(record,allow_nan=False,separators=(",",":")).encode()
            self.files.update(fileId=self.file_id,media_body=MediaIoBaseUpload(io.BytesIO(blob),mimetype="application/json",resumable=False),fields="id").execute(num_retries=0)
        except Exception:
            # No retries or change to the training path. The dashboard will show a stale heartbeat.
            pass

    def start_loop(self):
        if not self.enabled: return
        def loop():
            while not self.closed.is_set():
                self.publish()
                self.closed.wait(5)
        self.thread=threading.Thread(target=loop,daemon=True)
        self.thread.start()

    def stop_loop(self,status):
        self.closed.set()
        if self.thread: self.thread.join(timeout=12)
        with self.lock: self.sample["status"]=status
        if not self.thread or not self.thread.is_alive(): self.publish()
        else: self.enabled=False

    def phase(self,status):
        with self.lock: self.sample["status"]=status
        self.publish()
