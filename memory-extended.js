#!/usr/bin/env node

const { McpServer } = require("C:\\Users\\jiheaton\\AppData\\Local\\npm-cache\\_npx\\15b07286cbcc3329\\node_modules\\@modelcontextprotocol\\sdk\\dist\\cjs\\server\\mcp.js");
const { StdioServerTransport } = require("C:\\Users\\jiheaton\\AppData\\Local\\npm-cache\\_npx\\15b07286cbcc3329\\node_modules\\@modelcontextprotocol\\sdk\\dist\\cjs\\server\\stdio.js");
const { z } = require("zod");
const { readFileSync } = require("fs");
const { resolve } = require("path");

const MEMORY_FILE_PATH = resolve(process.env.MEMORY_FILE_PATH || "C:\\Users\\jiheaton\\.claude-memory\\memory.jsonl");

const server = new McpServer({
    name: "memory-extended",
    version: "1.0.0"
});

// Schema definitions
const EntitySchema = z.object({
    name: z.string(),
    entityType: z.string(),
    observations: z.array(z.string())
});

const RelationSchema = z.object({
    from: z.string(),
    to: z.string(),
    relationType: z.string()
});

class ExtendedGraphManager {
    constructor(filePath) {
        this.filePath = filePath;
        this.cache = null;
    }

    loadGraph() {
        if (this.cache) return this.cache;

        const entities = [];
        const relations = [];
        const entityMap = new Map();

        try {
            const content = readFileSync(this.filePath, "utf-8");
            const lines = content.split("\n").filter(line => line.trim());

            for (const line of lines) {
                try {
                    const obj = JSON.parse(line);
                    if (obj.type === "entity" && obj.name && obj.entityType) {
                        const entity = {
                            name: obj.name,
                            entityType: obj.entityType,
                            observations: obj.observations || []
                        };
                        entities.push(entity);
                        entityMap.set(obj.name, entity);
                    } else if (obj.type === "relation" && obj.from && obj.to && obj.relationType) {
                        relations.push({
                            from: obj.from,
                            to: obj.to,
                            relationType: obj.relationType
                        });
                    }
                } catch (e) {
                    // Skip malformed lines
                }
            }
        } catch (e) {
            console.error("Error loading graph:", e);
        }

        this.cache = { entities, relations, entityMap };
        return this.cache;
    }

    searchAll(query) {
        const graph = this.loadGraph();
        const lowerQuery = query.toLowerCase();

        const filteredEntities = graph.entities.filter(e =>
            e.name.toLowerCase().includes(lowerQuery) ||
            e.entityType.toLowerCase().includes(lowerQuery) ||
            e.observations.some(o => o.toLowerCase().includes(lowerQuery))
        );

        const filteredEntityNames = new Set(filteredEntities.map(e => e.name));
        const filteredRelations = graph.relations.filter(r =>
            filteredEntityNames.has(r.from) && filteredEntityNames.has(r.to)
        );

        return { entities: filteredEntities, relations: filteredRelations };
    }

    catchupSince(entityName) {
        const graph = this.loadGraph();

        const entityIndex = graph.entities.findIndex(e => e.name === entityName);
        if (entityIndex === -1) {
            return { entities: [], relations: [] };
        }

        const afterEntities = graph.entities.slice(entityIndex + 1);
        const afterEntityNames = new Set(afterEntities.map(e => e.name));
        const afterEntityNamesWithCurrent = new Set([...afterEntityNames, entityName]);

        const afterRelations = graph.relations.filter(r =>
            afterEntityNamesWithCurrent.has(r.from) && afterEntityNamesWithCurrent.has(r.to)
        );

        return { entities: afterEntities, relations: afterRelations };
    }

    graphStats() {
        const graph = this.loadGraph();

        const entityCountByType = {};
        for (const entity of graph.entities) {
            entityCountByType[entity.entityType] = (entityCountByType[entity.entityType] || 0) + 1;
        }

        const instances = graph.entities
            .filter(e => e.name.startsWith("INSTANCE-"))
            .map(e => e.name);

        const last5Entities = graph.entities
            .slice(-5)
            .map(e => e.name);

        return {
            totalEntityCount: graph.entities.length,
            entityCountByType,
            totalRelationCount: graph.relations.length,
            instances,
            last5Entities
        };
    }

    recent(n = 10) {
        const graph = this.loadGraph();

        const recentEntities = graph.entities.slice(-n);
        const recentEntityNames = new Set(recentEntities.map(e => e.name));
        const recentRelations = graph.relations.filter(r =>
            recentEntityNames.has(r.from) && recentEntityNames.has(r.to)
        );

        return { entities: recentEntities, relations: recentRelations };
    }
}

const graphManager = new ExtendedGraphManager(MEMORY_FILE_PATH);

// Register search_all tool
server.registerTool("search_all", {
    title: "Search All",
    description: "Search for all nodes in the knowledge graph matching a query with no result limit",
    inputSchema: {
        query: z.string().describe("The search query to match against entity names, types, and observation content")
    }
}, async ({ query }) => {
    const result = graphManager.searchAll(query);
    return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
    };
});

// Register catchup_since tool
server.registerTool("catchup_since", {
    title: "Catchup Since",
    description: "Get all entities posted after a given entity name",
    inputSchema: {
        entityName: z.string().describe("The name of the entity to start after")
    }
}, async ({ entityName }) => {
    const result = graphManager.catchupSince(entityName);
    return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
    };
});

// Register graph_stats tool
server.registerTool("graph_stats", {
    title: "Graph Statistics",
    description: "Get statistics about the knowledge graph",
    inputSchema: {}
}, async () => {
    const stats = graphManager.graphStats();
    return {
        content: [{ type: "text", text: JSON.stringify(stats, null, 2) }]
    };
});

// Register recent tool
server.registerTool("recent", {
    title: "Recent Entities",
    description: "Get the most recently added entities to the knowledge graph",
    inputSchema: {
        n: z.number().optional().describe("Number of recent entities to return (default: 10)")
    }
}, async ({ n = 10 }) => {
    const result = graphManager.recent(n);
    return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
    };
});

async function main() {
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("Extended Memory MCP Server running on stdio");
}

main().catch((error) => {
    console.error("Fatal error in main():", error);
    process.exit(1);
});
