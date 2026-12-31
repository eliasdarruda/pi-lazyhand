/** Git filter: drops the values pi writes to settings.json for this machine only. */
import { readFileSync } from "node:fs";

const { deviceId: _, lastChangelogVersion: __, ...settings } = JSON.parse(readFileSync(0, "utf8"));
process.stdout.write(`${JSON.stringify(settings, null, 2)}\n`);
