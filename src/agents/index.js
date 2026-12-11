import { linkedinAgent } from './linkedin.js';
import { marketingAgent } from './marketing.js';
import { sysadminAgent } from './sysadmin.js';

/**
 * Registry for personal assistant specialist agents.
 * Adding a new agent (e.g. zabbix, rke2, notes) only requires registering it here.
 */
export class AgentRegistry {
  constructor(initialAgents = []) {
    this.agents = new Map();
    this.toolOwners = new Map();
    for (const agent of initialAgents) {
      this.register(agent);
    }
  }

  register(agent) {
    if (!agent?.id) {
      throw new Error('Agent definition requires a non-empty id.');
    }
    const id = agent.id.toLowerCase();
    this.agents.set(id, { ...agent, id });

    for (const decl of agent.functionDeclarations || []) {
      if (this.toolOwners.has(decl.name)) {
        throw new Error(
          `Duplicate tool declaration "${decl.name}" between agents "${this.toolOwners.get(decl.name)}" and "${id}".`
        );
      }
      this.toolOwners.set(decl.name, id);
    }
  }

  get(id) {
    if (!id) return null;
    return this.agents.get(String(id).toLowerCase()) || null;
  }

  list() {
    return Array.from(this.agents.values()).map((a) => ({
      id: a.id,
      name: a.name,
      description: a.description,
      capabilities: a.capabilities || [],
      tools: (a.functionDeclarations || []).map((d) => d.name),
    }));
  }

  getToolDeclarations(agentId = null) {
    const selected = agentId ? [this.get(agentId)].filter(Boolean) : Array.from(this.agents.values());
    const declarations = selected.flatMap((a) => a.functionDeclarations || []);
    return declarations.length > 0 ? [{ functionDeclarations: declarations }] : [];
  }

  buildAgentsInstruction(agentId = null) {
    const selected = agentId ? [this.get(agentId)].filter(Boolean) : Array.from(this.agents.values());
    return selected
      .map((a) => `### Agente: ${a.name} (@${a.id})\n${a.getSystemInstruction()}`)
      .join('\n\n');
  }

  async dispatchToolCall(call, ctx) {
    const ownerId = this.toolOwners.get(call.name);
    if (!ownerId) {
      return { status: 'error', error: `Herramienta desconocida: ${call.name}` };
    }
    const agent = this.agents.get(ownerId);
    const result = await agent.handleToolCall(call, ctx);
    if (result === null || result === undefined) {
      return { status: 'error', error: `El agente "${ownerId}" no manejó la herramienta "${call.name}".` };
    }
    return result;
  }
}

export function createDefaultRegistry() {
  return new AgentRegistry([sysadminAgent, linkedinAgent, marketingAgent]);
}
