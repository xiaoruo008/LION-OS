export const businessOperations = {
  'competitor:search': 'RESEARCHING', 'competitor:importUrl': 'RESEARCHING', 'analysis:run': 'ANALYZING',
  'hermes:submit': 'GENERATING', 'hermes:renderVideo': 'EDITING', 'comfyui:generate': 'GENERATING',
  'commercial:hermesProduce': 'GENERATING',
  'timeline:render': 'EDITING', 'timeline:renderLocalEdit': 'EDITING', 'qa:run': 'REVIEWING', 'review:decide': 'REVIEWING',
  'commercial:inspectProduct': 'ANALYZING',
  'commercial:inspectProductDetails': 'ANALYZING',
  'commercial:reviewReference': 'RESEARCHING',
} as const;

export type BusinessOperation = keyof typeof businessOperations;
export type BusinessPhase = typeof businessOperations[BusinessOperation] | 'PLANNING' | 'WAITING_CONFIRMATION' | 'COMPLETED' | 'FAILED';

export interface WorkstreamFinding {
  readonly kind: 'source' | 'search' | 'product' | 'plan';
  readonly label: string;
  readonly ok: boolean;
  readonly detail?: string;
  readonly sourceUrl?: string;
  readonly assetId?: string;
}

export interface BusinessTaskEvent {
  readonly kind: 'business_task';
  readonly version: 1;
  readonly operation: BusinessOperation;
  readonly operationId: string;
  readonly projectId: string;
  readonly phase: BusinessPhase;
  readonly at: string;
  readonly finding?: WorkstreamFinding;
}

export function isBusinessTaskEvent(value: unknown): value is BusinessTaskEvent {
  if (!value || typeof value !== 'object') return false;
  const event = value as Partial<BusinessTaskEvent>;
  return event.kind === 'business_task' && event.version === 1 && typeof event.projectId === 'string' &&
    typeof event.operationId === 'string' && typeof event.operation === 'string' && Object.hasOwn(businessOperations, event.operation) &&
    typeof event.at === 'string' && (Object.values(businessOperations).includes(event.phase as typeof businessOperations[BusinessOperation]) ||
      event.phase === 'PLANNING' || event.phase === 'WAITING_CONFIRMATION' || event.phase === 'COMPLETED' || event.phase === 'FAILED');
}

export type CompanionPhase = BusinessPhase | 'STARTING' | 'IDLE' | 'LISTENING' | 'SLEEPING';
export type SpeechPhase = 'IDLE' | 'PLAYING' | 'ENDED' | 'INTERRUPTED';

/** Presentation snapshot, projected from business events and native media or UI state. */
export interface CompanionActivity {
  readonly version: 1;
  readonly phase: CompanionPhase;
  readonly speech: { readonly phase: SpeechPhase; readonly muted: boolean };
}

export const companionActivityEvent = 'lion:companion-activity';
