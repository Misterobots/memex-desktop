#!/usr/bin/env node
// `memex` CLI and MCP server entry (plans I2/I3). The implementation is ESM in ../cli.
"use strict";
const { pathToFileURL } = require("node:url");
const { join } = require("node:path");

import(pathToFileURL(join(__dirname, "..", "cli", "main.mjs")).href)
  .then((m) => m.main())
  .catch((e) => { process.stderr.write(`memex: ${e && e.stack ? e.stack : e}\n`); process.exitCode = 1; });
