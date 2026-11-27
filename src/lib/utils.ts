import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || Number.isNaN(bytes)) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = bytes / 1024;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  return `${value.toFixed(value >= 100 ? 0 : 1)} ${units[idx]}`;
}

export function shortenIri(
  iri: string,
  prefixes?: Record<string, string>,
): string {
  if (!iri) return "";
  if (prefixes) {
    let bestPrefix = "";
    let bestNs = "";
    for (const [pfx, ns] of Object.entries(prefixes)) {
      if (iri.startsWith(ns) && ns.length > bestNs.length) {
        bestPrefix = pfx;
        bestNs = ns;
      }
    }
    if (bestPrefix) {
      const local = iri.slice(bestNs.length);
      if (local && !local.includes(" ")) {
        return `${bestPrefix}:${local}`;
      }
    }
  }
  if (iri.startsWith("https://data.emobon.embrc.eu/")) {
    return iri
      .replace("https://data.emobon.embrc.eu/", "emobon:")
      .replace(/\/$/, "");
  }
  return iri;
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\/\S+$/i.test(value.trim());
}
