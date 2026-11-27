import type {
  A2UIComponentNode,
  A2UIMessage,
  A2UISurfaceState,
  BoundValue,
} from "./types.ts";

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenceMatch = trimmed.match(/^```(?:json|jsonl)?\s*\n?([\s\S]*?)\n?```$/i);
  if (fenceMatch) return fenceMatch[1].trim();
  return trimmed;
}

function normalizeMessage(item: unknown): A2UIMessage | null {
  if (!item || typeof item !== "object") return null;
  const obj = item as Record<string, unknown>;
  if ("createSurface" in obj) return obj as unknown as A2UIMessage;
  if ("updateComponents" in obj) return obj as unknown as A2UIMessage;
  if ("updateDataModel" in obj) return obj as unknown as A2UIMessage;
  if ("deleteSurface" in obj) return obj as unknown as A2UIMessage;

  // Accept v0.8 aliases if an LLM emits them
  if ("surfaceUpdate" in obj && obj.surfaceUpdate && typeof obj.surfaceUpdate === "object") {
    const su = obj.surfaceUpdate as Record<string, unknown>;
    return {
      updateComponents: {
        surfaceId: String(su.surfaceId ?? "main"),
        components: Array.isArray(su.components)
          ? (su.components as A2UIComponentNode[])
          : [],
      },
    };
  }
  if ("beginRendering" in obj && obj.beginRendering && typeof obj.beginRendering === "object") {
    const br = obj.beginRendering as Record<string, unknown>;
    return {
      createSurface: {
        surfaceId: String(br.surfaceId ?? "main"),
        root: typeof br.root === "string" ? br.root : undefined,
      },
    };
  }
  return null;
}

export function parseA2UIPayload(input: unknown): A2UIMessage[] {
  let parsed: unknown = input;

  if (typeof input === "string") {
    const cleaned = stripCodeFences(input);
    if (!cleaned) return [];
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      // Try JSONL fallback (one message per line)
      const lines = cleaned
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const out: A2UIMessage[] = [];
      for (const line of lines) {
        try {
          const msg = normalizeMessage(JSON.parse(line));
          if (msg) out.push(msg);
        } catch {
          // ignore unparseable line
        }
      }
      if (out.length > 0) return out;

      // Try extracting first JSON array/object block
      const arrayMatch = cleaned.match(/\[[\s\S]*\]/);
      if (arrayMatch) {
        parsed = JSON.parse(arrayMatch[0]);
      } else {
        const objMatch = cleaned.match(/\{[\s\S]*\}/);
        if (!objMatch) return [];
        parsed = JSON.parse(objMatch[0]);
      }
    }
  }

  if (Array.isArray(parsed)) {
    return parsed
      .map(normalizeMessage)
      .filter((m): m is A2UIMessage => m !== null);
  }

  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (Array.isArray(obj.messages)) {
      return obj.messages
        .map(normalizeMessage)
        .filter((m): m is A2UIMessage => m !== null);
    }
    const single = normalizeMessage(obj);
    return single ? [single] : [];
  }

  return [];
}

/** RFC 6901 JSON Pointer lookup. */
export function resolvePointer(dataModel: unknown, pointer: string): unknown {
  if (!pointer || pointer === "/") return dataModel;
  const parts = pointer
    .replace(/^\//, "")
    .split("/")
    .map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
  let current: unknown = dataModel;
  for (const part of parts) {
    if (current == null || typeof current !== "object") return undefined;
    if (Array.isArray(current)) {
      const idx = Number(part);
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
        return undefined;
      }
      current = current[idx];
    } else {
      current = (current as Record<string, unknown>)[part];
    }
  }
  return current;
}

function setPointer(
  target: Record<string, unknown>,
  pointer: string | undefined,
  value: unknown,
): Record<string, unknown> {
  if (!pointer || pointer === "/") {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return { ...target, ...(value as Record<string, unknown>) };
    }
    return target;
  }
  const parts = pointer
    .replace(/^\//, "")
    .split("/")
    .map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"));
  const root: Record<string, unknown> = { ...target };
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const key = parts[i];
    const next = cur[key];
    cur[key] =
      next && typeof next === "object" && !Array.isArray(next)
        ? { ...(next as Record<string, unknown>) }
        : {};
    cur = cur[key] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
  return root;
}

export function resolveBoundValue(
  val: unknown,
  dataModel: Record<string, unknown>,
): string | number | boolean | undefined {
  if (val == null) return undefined;
  if (
    typeof val === "string" ||
    typeof val === "number" ||
    typeof val === "boolean"
  ) {
    return val;
  }
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    if ("literalString" in obj) return String(obj.literalString ?? "");
    if ("literalNumber" in obj) return Number(obj.literalNumber);
    if ("literalBoolean" in obj) return Boolean(obj.literalBoolean);
    if ("path" in obj && typeof obj.path === "string") {
      const resolved = resolvePointer(dataModel, obj.path);
      if (
        typeof resolved === "string" ||
        typeof resolved === "number" ||
        typeof resolved === "boolean"
      ) {
        return resolved;
      }
      return resolved == null ? undefined : JSON.stringify(resolved);
    }
  }
  return undefined;
}

export function resolveBoundText(
  val: BoundValue | unknown,
  dataModel: Record<string, unknown>,
): string {
  const resolved = resolveBoundValue(val, dataModel);
  return resolved === undefined ? "" : String(resolved);
}

export function resolveBoundData<T = unknown>(
  val: unknown,
  dataModel: Record<string, unknown>,
): T | undefined {
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const obj = val as Record<string, unknown>;
    if ("path" in obj && typeof obj.path === "string") {
      return resolvePointer(dataModel, obj.path) as T | undefined;
    }
  }
  return val as T | undefined;
}

function collectReferencedChildIds(components: Map<string, A2UIComponentNode>): Set<string> {
  const referenced = new Set<string>();
  for (const node of components.values()) {
    const entry = Object.values(node.component)[0];
    if (!entry) continue;
    if (typeof entry.child === "string") referenced.add(entry.child);
    if (typeof entry.footer === "string") referenced.add(entry.footer);
    if (Array.isArray(entry.children)) {
      for (const c of entry.children) {
        if (typeof c === "string") referenced.add(c);
      }
    }
    if (Array.isArray(entry.tabs)) {
      for (const t of entry.tabs) {
        if (t && typeof t === "object" && typeof (t as Record<string, unknown>).child === "string") {
          referenced.add((t as Record<string, unknown>).child as string);
        }
      }
    }
  }
  return referenced;
}

export function reduceA2UIMessages(messages: A2UIMessage[]): A2UISurfaceState | null {
  if (messages.length === 0) return null;

  let surfaceId = "main";
  let explicitRoot: string | null = null;
  const components = new Map<string, A2UIComponentNode>();
  let dataModel: Record<string, unknown> = {};
  const warnings: string[] = [];

  for (const msg of messages) {
    if ("createSurface" in msg) {
      surfaceId = msg.createSurface.surfaceId || surfaceId;
      if (msg.createSurface.root) explicitRoot = msg.createSurface.root;
    } else if ("updateComponents" in msg) {
      if (msg.updateComponents.surfaceId) {
        surfaceId = msg.updateComponents.surfaceId;
      }
      for (const node of msg.updateComponents.components) {
        if (node && typeof node.id === "string" && node.component) {
          components.set(node.id, node);
        }
      }
    } else if ("updateDataModel" in msg) {
      dataModel = setPointer(
        dataModel,
        msg.updateDataModel.path,
        msg.updateDataModel.value,
      );
    } else if ("deleteSurface" in msg) {
      components.clear();
      dataModel = {};
      explicitRoot = null;
    }
  }

  if (components.size === 0) return null;

  let rootId: string | null = null;
  if (explicitRoot && components.has(explicitRoot)) {
    rootId = explicitRoot;
  } else {
    for (const candidate of ["root", "surface-root", "card-root", "main"]) {
      if (components.has(candidate)) {
        rootId = candidate;
        break;
      }
    }
  }

  if (!rootId) {
    const referenced = collectReferencedChildIds(components);
    for (const id of components.keys()) {
      if (!referenced.has(id)) {
        rootId = id;
        break;
      }
    }
  }

  if (!rootId) {
    rootId = components.keys().next().value ?? null;
  }

  return {
    surfaceId,
    rootId,
    components,
    dataModel,
    warnings,
  };
}
