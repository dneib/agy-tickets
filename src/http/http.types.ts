import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { Logger } from '../logger.ts';
import type { WorkflowService } from '../services/workflow.ts';
import type { ProjectConfig } from '../types.ts';
import type { HandoffBus } from './handoff-bus.ts';
import type { SseHub } from './sse.ts';

export interface DashboardHandle {
  server: Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

export interface StaticAsset {
  contentType: string;
  body: Buffer;
}

export type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
) => Promise<void> | void;

export interface DashboardRouteDependencies {
  workflow: WorkflowService;
  config: ProjectConfig;
  sse: SseHub;
  handoffBus: HandoffBus;
  logger: Logger;
}
