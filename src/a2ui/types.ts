export type BoundValue =
  | string
  | number
  | boolean
  | { literalString: string }
  | { literalNumber: number }
  | { literalBoolean: boolean }
  | { path: string };

export interface A2UIAction {
  name:
    | "ask_followup"
    | "run_sparql"
    | "run_multi_concept_sparql"
    | "open_url"
    | string;
  label?: string;
  prompt?: string;
  sparql?: string;
  url?: string;
  context?: Record<string, unknown>;
}

export interface A2UIComponentNode {
  id: string;
  component: Record<string, Record<string, unknown>>;
}

export interface CreateSurfaceMessage {
  createSurface: {
    surfaceId: string;
    catalogId?: string;
    root?: string;
  };
}

export interface UpdateComponentsMessage {
  updateComponents: {
    surfaceId: string;
    components: A2UIComponentNode[];
  };
}

export interface UpdateDataModelMessage {
  updateDataModel: {
    surfaceId: string;
    path?: string;
    value?: unknown;
    op?: "replace" | "merge" | "remove";
  };
}

export interface DeleteSurfaceMessage {
  deleteSurface: {
    surfaceId: string;
  };
}

export type A2UIMessage =
  | CreateSurfaceMessage
  | UpdateComponentsMessage
  | UpdateDataModelMessage
  | DeleteSurfaceMessage;

export interface A2UISurfaceState {
  surfaceId: string;
  rootId: string | null;
  components: Map<string, A2UIComponentNode>;
  dataModel: Record<string, unknown>;
  warnings: string[];
}
