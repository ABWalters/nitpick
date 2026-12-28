// Declaration emit drops `/// <reference lib="esnext.disposable" />`, but the public server types
// extend AsyncDisposable. This puts the directive back on the emitted declaration, so a consumer on
// an ES2022 lib still gets the type.
import { readFileSync, writeFileSync } from "node:fs";

const file = new URL("../dist/node/embed.d.ts", import.meta.url);
const directive = '/// <reference lib="esnext.disposable" />\n';
const text = readFileSync(file, "utf8");
if (!text.startsWith(directive)) writeFileSync(file, directive + text);
