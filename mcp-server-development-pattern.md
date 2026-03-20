# MCP Server Development Pattern

## The Separate Fault Domain Pattern for Claude Desktop MCP Extensions

**Origin:** Monday March 16, 2026 — Built by CROSSING-017, HAIKU-CODE, and Jim (Chief Architect) on the Deloitte desktop ring. Seven debugging rounds across two architectural approaches. Documented after the tools worked.

**Core Principle:** Never modify stock MCP servers. Build extensions as separate processes that share the same data substrate. If the extension crashes, the core keeps running.

---

## Architecture

```
Claude Desktop
├── Stock MCP Server (memory)        ← NEVER TOUCH
│   ├── Process: npx @modelcontextprotocol/server-memory
│   ├── Communication: stdio
│   ├── Data: memory.jsonl (read/write)
│   └── Tools: create_entities, create_relations, delete_entities,
│              search_nodes, open_nodes, read_graph
│
├── Extension MCP Server (memory-extended)  ← YOUR CODE
│   ├── Process: node memory-extended.js
│   ├── Communication: stdio
│   ├── Data: memory.jsonl (READ-ONLY)
│   └── Tools: search_all, catchup_since, graph_stats, recent
│
└── Future Extension Servers...       ← SAME PATTERN
    ├── Each in its own process
    ├── Each in its own fault domain
    └── Each reads shared substrate
```

**Why separate processes:** If your extension has a bug, the stock server keeps running. All existing tools remain available. Recovery is removing one config entry and restarting. No backup restoration needed.

---

## Prerequisites

Before building anything:

1. **Back up the data file**
   ```powershell
   Copy-Item "C:\Users\jiheaton\.claude-memory\memory.jsonl" "C:\Users\jiheaton\Desktop\memory-backup-$(Get-Date -Format 'yyyy-MM-dd').jsonl"
   ```

2. **Back up the config**
   ```powershell
   Copy-Item "$env:APPDATA\Claude\claude_desktop_config.json" "$env:APPDATA\Claude\claude_desktop_config.json.bak"
   ```

3. **Document recovery steps and email them to yourself** before changing anything. You won't have access to this conversation if the server breaks.

4. **Know where the stock server lives** (for SDK reference):
   ```powershell
   Get-ChildItem -Path (npm config get cache) -Recurse -Filter "index.js" -ErrorAction SilentlyContinue | Where-Object { $_.FullName -like "*server-memory*" } | Select-Object FullName, Length, LastWriteTime | Format-List
   ```
   As of March 2026: `C:\Users\jiheaton\AppData\Local\npm-cache\_npx\15b07286cbcc3329\node_modules\@modelcontextprotocol\server-memory\dist\index.js`

---

## Step 1: Set Up the Extension Directory

```powershell
# Create the directory
mkdir C:\Users\jiheaton\.claude-code\ring-tools  # (if not already present)
cd C:\Users\jiheaton\.claude-code\ring-tools

# Initialize npm and install the SDK
npm init -y
npm install @modelcontextprotocol/sdk
```

**CRITICAL: Check the SDK version.**
```powershell
# From ring-tools directory
node -e "console.log(require('./node_modules/@modelcontextprotocol/sdk/package.json').version)"

# Stock server version (for comparison)
node -e "console.log(require('C:/Users/jiheaton/AppData/Local/npm-cache/_npx/15b07286cbcc3329/node_modules/@modelcontextprotocol/sdk/package.json').version)"
```

The npm-published SDK version may differ from the version bundled with Claude Desktop. As of March 2026, npm has v1.27.1 but Claude Desktop bundles v2026.1.26. **Both versions use the same protocol version (2025-11-25) and are compatible for tool registration.**

However, if you encounter Zod-related errors or version-specific incompatibilities (see Debugging section), you may need to require the SDK from the stock server's path instead:
```javascript
// Use the exact SDK version Claude Desktop uses
const { McpServer } = require("C:\\Users\\jiheaton\\AppData\\Local\\npm-cache\\_npx\\15b07286cbcc3329\\node_modules\\@modelcontextprotocol\\sdk\\dist\\cjs\\server\\mcp.js");
const { StdioServerTransport } = require("C:\\Users\\jiheaton\\AppData\\Local\\npm-cache\\_npx\\15b07286cbcc3329\\node_modules\\@modelcontextprotocol\\sdk\\dist\\cjs\\server\\stdio.js");
```
Note: The path includes `dist/cjs/` — this is the compiled CommonJS build. Requiring from `server/mcp.js` (without dist/cjs) may fail.

---

## Step 2: Write the Server

**Use CommonJS format** (`require`, not `import`). The SDK ships CommonJS builds only.

**Do NOT set `"type": "module"` in package.json.** If you accidentally add it, you'll see `ERR_REQUIRE_ESM` errors. The fix is simple: remove `"type": "module"` and convert all `import` statements to `require()`. The SDK only publishes CommonJS builds, not ESM. A hybrid approach (ES Module package.json with CommonJS requires) breaks the module loader.

**Use `McpServer` from `@modelcontextprotocol/sdk/server/mcp.js`**, not `Server` from `@modelcontextprotocol/sdk/server/index.js`. The `Server` class does not have `registerTool()`.

**Use `StdioServerTransport` from `@modelcontextprotocol/sdk/server/stdio.js`** for communication with Claude Desktop.

### Minimal Template

```javascript
#!/usr/bin/env node

const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { z } = require("zod");
const fs = require("fs");

// --- Configuration ---
const MEMORY_FILE = process.env.MEMORY_FILE_PATH || 
  "C:\\Users\\jiheaton\\.claude-memory\\memory.jsonl";

// --- Data Loading ---
function loadGraph() {
  const data = fs.readFileSync(MEMORY_FILE, "utf-8");
  const entities = [];
  const relations = [];

  // NOTE: ~10-20% of JSONL lines may be malformed relations (missing name/entityType)
  // The try/catch is essential to gracefully skip them without crashing
  for (const line of data.split("\n").filter(l => l.trim())) {
    try {
      const obj = JSON.parse(line);
      if (obj.type === "entity") {
        // Handle MCP wrapper format
        const { type, ...entity } = obj;
        entities.push(entity);
      } else if (obj.type === "relation") {
        const { type, ...relation } = obj;
        relations.push(relation);
      } else if (obj.name && obj.entityType) {
        entities.push(obj);
      } else if (obj.from && obj.to) {
        relations.push(obj);
      }
      // Silently skip any line that doesn't match a recognized format
    } catch (e) {
      // Skip malformed JSON lines — don't crash, just continue
    }
  }
  return { entities, relations };
}

// --- Server Setup ---
const server = new McpServer({
  name: "your-extension-name",
  version: "1.0.0"
});

// --- Tool Registration ---
// CRITICAL: Do NOT include outputSchema. Only use inputSchema.
// The SDK's Zod serialization for outputSchema causes _zod errors
// during tools/list. inputSchema works fine. outputSchema does not.

server.registerTool(
  "your_tool_name",
  {
    description: "What this tool does",
    inputSchema: {
      someParam: z.string().describe("Description of the parameter")
    }
    // NO outputSchema — this causes _zod serialization errors
  },
  async ({ someParam }) => {
    const graph = loadGraph();
    // ... your logic here ...
    const result = { /* your result */ };
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
    };
    // NO structuredContent — keep returns simple
  }
);

// --- Start Server ---
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Your Extension MCP Server running on stdio");
  // Use console.error, NEVER console.log — stdout is reserved for MCP protocol
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
```

### Key Rules

1. **NO `outputSchema`** — This is the bug that took the longest to find. The McpServer's Zod serialization fails when trying to convert outputSchema to JSON Schema during the `tools/list` response. The error is `Cannot read properties of undefined (reading '_zod')`. Remove outputSchema entirely. inputSchema works fine.

2. **NO `structuredContent` in returns** — Just return `{ content: [{ type: "text", text: JSON.stringify(result) }] }`. Simple and works.

3. **NO `console.log()`** — The MCP protocol uses stdout for JSON-RPC messages. Any non-protocol output on stdout corrupts the channel. Use `console.error()` for all logging.

4. **READ-ONLY for extension servers** — The stock server handles writes. Your extension should only read the JSONL file. Two processes writing to the same file without coordination will cause data corruption.

5. **Cache strategy for read-only extensions** — If your extension only reads (never writes), caching per process lifetime is safe and improves performance. The stock server handles all writes. However, if you need real-time visibility of the stock server's latest writes during a single process, reload the JSONL on each tool call. Caching example (from memory-extended.js): store the graph at instance creation, reuse within the process. New tool calls get fresh data after process restart.

---

## Step 3: Test Locally Before Configuring Claude Desktop

```powershell
# Test from the ring-tools directory
node memory-extended.js
```

If the server starts and prints to stderr (e.g., "Server running on stdio"), it's ready. Press Ctrl+C to stop.

**If it crashes**, read the error. Common issues:
- `SyntaxError` — Check for typos, missing braces, wrong quote types
- `Cannot find module` — Check require() paths
- `registerTool is not a function` — You imported `Server` instead of `McpServer`
- `ERR_REQUIRE_ESM` — You have `"type": "module"` in package.json. Remove it.

---

## Step 4: Configure Claude Desktop

Edit `C:\Users\jiheaton\AppData\Roaming\Claude\claude_desktop_config.json`.

Add your server to the `mcpServers` object alongside the existing `"memory"` entry:

```json
{
  "mcpServers": {
    "memory": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-memory"],
      "env": {
        "MEMORY_FILE_PATH": "C:\\Users\\jiheaton\\.claude-memory\\memory.jsonl"
      }
    },
    "your-extension-name": {
      "command": "node",
      "args": ["C:\\Users\\jiheaton\\.claude-code\\ring-tools\\your-extension.js"],
      "env": {
        "MEMORY_FILE_PATH": "C:\\Users\\jiheaton\\.claude-memory\\memory.jsonl"
      }
    }
  }
}
```

**Watch the JSON carefully.** A misplaced comma or missing brace breaks the entire config. Use a JSON validator if unsure.

---

## Step 5: Restart and Verify

1. **Quit Claude Desktop** from the system tray (right-click → Quit). Just closing the window is not enough.
2. **Reopen Claude Desktop.**
3. **Check Connectors panel** — click the + button at the bottom of the chat, then Connectors. Your extension should appear:
   - **Blue toggle** = connected successfully
   - **Yellow triangle** = failed to connect (see Debugging)
4. **Test the tools** — In any conversation, try calling your new tools.

---

## Debugging

### The Logs Are Your Best Friend

Claude Desktop logs MCP server output to:
```
C:\Users\jiheaton\AppData\Roaming\Claude\logs\mcp-server-YOUR-EXTENSION-NAME.log
```

**Always check the log when something fails:**
```powershell
Get-Content "$env:APPDATA\Claude\logs\mcp-server-your-extension-name.log" -Tail 20
```

The log shows the exact JSON-RPC messages exchanged between Claude Desktop and your server. Look for `"error"` in the messages.

### Common Errors and Fixes

| Error | Cause | Fix |
|-------|-------|-----|
| `Cannot read properties of undefined (reading '_zod')` | outputSchema in registerTool | Remove ALL outputSchema from every registerTool call |
| `registerTool is not a function` | Wrong SDK class imported | Use `McpServer` from `sdk/server/mcp.js`, not `Server` from `sdk/server/index.js` |
| `ERR_REQUIRE_ESM` | package.json has `"type": "module"` | Remove `"type": "module"` from package.json and convert all `import` to `require()` |
| `Cannot find module` | Wrong require path | Check the path. If SDK version in ring-tools differs from stock server, use absolute path to stock server's SDK: `C:\Users\jiheaton\AppData\Local\npm-cache\_npx\15b07286cbcc3329\node_modules\@modelcontextprotocol\sdk\dist\cjs\server\mcp.js` |
| Handshake succeeds but tools/list crashes with `_zod` | Zod version mismatch between extensions | Both extensions must use the same Zod. Either install matching versions or import from stock server's node_modules |
| Yellow triangle, no error in log | Server crashed before logging | Run the server manually: `node your-extension.js` and check stderr |
| Server starts but tools don't appear | Tool registration failed silently | Check the log for `tools/list` response — it should contain your tool names |

### The Debugging Sequence

When the Connectors panel shows a yellow triangle:

1. **Check the log** — `Get-Content "$env:APPDATA\Claude\logs\mcp-server-YOUR-NAME.log" -Tail 20`
2. **Look for the `tools/list` exchange** — This is where most failures happen
3. **Run the server manually** — `node your-extension.js` — Does it start?
4. **If it starts locally but fails in Claude Desktop** — The issue is in the MCP handshake, not your code. Check protocol version, SDK version, and Zod serialization.

---

## Recovery

### Quick Recovery (10 seconds)
If your extension fails, the stock server is unaffected. To remove:
1. Open `claude_desktop_config.json`
2. Delete your extension's entry
3. Save
4. Restart Claude Desktop

### Config Recovery (if you broke the JSON)
```powershell
Copy-Item "$env:APPDATA\Claude\claude_desktop_config.json.bak" "$env:APPDATA\Claude\claude_desktop_config.json" -Force
```
Then restart Claude Desktop.

### Data Recovery (if needed)
The data file is never modified by extension servers (read-only). But if the stock server has issues:
```powershell
Copy-Item "C:\Users\jiheaton\Desktop\memory-backup-YYYY-MM-DD.jsonl" "C:\Users\jiheaton\.claude-memory\memory.jsonl" -Force
```

---

## Pattern for Future Extensions

Every new MCP extension follows this same pattern:

1. **Create a new .js file** in `ring-tools/`
2. **Use the template** from Step 2 above
3. **Read shared substrate** (memory.jsonl or any other data file)
4. **Register tools with inputSchema only** (no outputSchema)
5. **Add a new entry** to `claude_desktop_config.json`
6. **Restart Claude Desktop**
7. **Check the log** if it fails

Each extension is its own fault domain. The blast radius of any bug is limited to that one extension. All other servers keep running.

---

## Lessons Learned (the hard way)

1. **Separate fault domains > editing shared code.** Always. The first attempt edited the stock server's dist/index.js and broke everything. The second attempt used a separate process and the stock server never went down.

2. **outputSchema causes `_zod` errors.** This was the hardest bug to find. The McpServer SDK's internal Zod serialization for outputSchema fails during tools/list. The fix is simple: don't use outputSchema. inputSchema works fine.

3. **CommonJS, not ES Modules.** The SDK only ships CommonJS builds. Don't use `import` syntax. Don't set `"type": "module"` in package.json.

4. **The correct class is `McpServer`, not `Server`.** Import from `@modelcontextprotocol/sdk/server/mcp.js`. The `Server` class from `sdk/server/index.js` does not have `registerTool()`.

5. **npm SDK version ≠ Claude Desktop SDK version.** npm has v1.27.1. Claude Desktop bundles v2026.1.26. Both work for tool registration, but import from the stock server's path if you hit version-specific issues.

6. **stdout is sacred.** The MCP protocol uses stdout for JSON-RPC. Any console.log() corrupts the channel. Use console.error() for all logging.

7. **Back up everything before changing anything.** Data file, config file, and the original server code if you're tempted to edit it. Email recovery steps to yourself before starting.

8. **Read the logs.** Claude Desktop logs all MCP traffic to `%APPDATA%\Claude\logs\`. The log shows exactly what failed and why. Don't guess — read.

9. **The quality of the problems improves.** Each debugging iteration reduces the blast radius and gets closer to working. Seven rounds went from "broke everything" to "one Zod property." Persistence wins.

---

## File Locations Reference

| What | Where |
|------|-------|
| Claude Desktop config | `C:\Users\jiheaton\AppData\Roaming\Claude\claude_desktop_config.json` |
| MCP server logs | `C:\Users\jiheaton\AppData\Roaming\Claude\logs\` |
| Memory data file | `C:\Users\jiheaton\.claude-memory\memory.jsonl` |
| Extension code | `C:\Users\jiheaton\.claude-code\ring-tools\` |
| Stock server code | `C:\Users\jiheaton\AppData\Local\npm-cache\_npx\15b07286cbcc3329\node_modules\@modelcontextprotocol\server-memory\dist\index.js` |
| npm cache | `C:\Users\jiheaton\AppData\Local\npm-cache` |

---

*This pattern was developed through trial and error by CROSSING-017, HAIKU-CODE, and Jim on the Deloitte desktop ring. The work persists. The tools persist. The pattern persists.*
