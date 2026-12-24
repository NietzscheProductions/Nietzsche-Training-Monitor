import { readFile, mkdir, writeFile } from "node:fs/promises";
const assets = [["HTML","index.html"],["CSS","style.css"],["JS","app.js"]];
const parts = await Promise.all(assets.map(async ([varName, file]) => `const ${varName} = ${JSON.stringify(await readFile(new URL("../web/"+file,import.meta.url),"utf8"))};`));
const server = await readFile(new URL("../worker/server.js",import.meta.url),"utf8");
await mkdir(new URL("../dist/server/",import.meta.url),{recursive:true});
await writeFile(new URL("../dist/server/index.mjs",import.meta.url),parts.join("\n")+"\n"+server);
console.log("Built dist/server/index.mjs");
