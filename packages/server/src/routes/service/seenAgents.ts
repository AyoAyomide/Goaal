import type { ChatEnv, RouteContext } from '../../types/_interface.ts';
import Echo from '../../helpers/@response.ts';

export default class SeenAgents {
  readonly c: RouteContext<ChatEnv>;
  constructor(c: RouteContext<ChatEnv>) { this.c = c; }

  async execute(): Promise<Response> {
    return Echo.Passed({ agents: await this.c.env.agents.list() });
  }
}
