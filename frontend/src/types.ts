export type Bucket = 'healthy' | 'zombie' | 'silent_failure' | 'hidden_gem' | 'unverified';

export interface Feature {
  identifier: string;
  name: string;
  bucket: Bucket;
  bucket_source?: 'rule_engine' | 'llm';
  llm_suggested_bucket?: string;
  reasoning: string;
  key_metric?: string;
  metrics?: {
    usage_events: number | string;
    unique_users: number | string;
    error_count: number | string;
  };
  _warning?: string;
}

export type SSEEventType =
  | 'task_started'
  | 'thinking'
  | 'tool_call'
  | 'tool_result'
  | 'agent_message'
  | 'done'
  | 'error';

export interface TaskStartedEvent {
  type: 'task_started';
  task: string;
}

export interface ThinkingEvent {
  type: 'thinking';
  step: number;
}

export interface ToolCallEvent {
  type: 'tool_call';
  step: number;
  name: string;
  args: Record<string, unknown>;
  sql?: string;
}

export interface ToolResultEvent {
  type: 'tool_result';
  step: number;
  name: string;
  success: boolean;
  summary: string;
}

export interface AgentMessageEvent {
  type: 'agent_message';
  content: string;
}

export interface DoneEvent {
  type: 'done';
  classification: Feature[] | null;
  tool_calls_used: number;
  hit_limit: boolean;
}

export interface ErrorEvent {
  type: 'error';
  message: string;
}

export type SSEEvent =
  | TaskStartedEvent
  | ThinkingEvent
  | ToolCallEvent
  | ToolResultEvent
  | AgentMessageEvent
  | DoneEvent
  | ErrorEvent;
