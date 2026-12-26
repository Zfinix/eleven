import { type PlainId, t } from "../../i18n";
import type { Fn } from "../model";
import type { FunctionModule, FunctionModules } from "./functionModules";

export type FnSort = "files" | "modules" | "address" | "name";

export type FnShow = "all" | "yours" | "renamed" | "imports";

/** A group is an origin heading like Your code or Libraries; a folder is a package or namespace; a file is a decompiled source file; a class is a C++ or Objective-C class. */
export type TreeKind = "group" | "folder" | "file" | "class";

export type FnRow =
  | { readonly kind: "node"; readonly path: string; readonly name: string; readonly tree: TreeKind; readonly ext: string; readonly depth: number; readonly count: number; readonly open: boolean }
  | { readonly kind: "fn"; readonly fn: Fn; readonly label: string; readonly depth: number; readonly where?: string; readonly module?: FunctionModule };

/** Where a function comes from: the program's own code, or something it was built with. */
export type Origin = "yours" | "libraries" | "imports" | "runtime";

const ORIGINS: readonly Origin[] = ["yours", "libraries", "imports", "runtime"];

export const ORIGIN_LABEL: Readonly<Record<Origin, PlainId>> = { yours: "workbench.side.origin.yours", libraries: "workbench.side.origin.libraries", imports: "workbench.side.origin.imports", runtime: "workbench.side.origin.runtime" };

/** Packages that ship inside apps rather than being written for them: Android, Kotlin, Google, Facebook, Square and the usual SDKs. */
const LIBRARY_PACKAGE = /^(?:android|androidx|kotlin|kotlinx|java|javax|dalvik|sun|j\$|_COROUTINE|com[./](?:google|facebook|squareup|android|fasterxml|bumptech|airbnb|swmansion|th3rdwave|reactnativecommunity)|okhttp3|okio|retrofit2|io[./](?:reactivex|sentry|ktor|grpc|opentelemetry)|rx|dagger|org[./](?:jetbrains|intellij|apache|json|xmlpull|chromium|reactivestreams)|bolts|coil|app[./]notifee|expo|host[./]exp)(?:[./$]|$)/;

/** Code the compiler or toolchain adds to every program: Swift and Objective-C runtime glue, C runtime startup, stack checks. */
const RUNTIME_NAME = /^(?:_?\$s|_?\$S|_+swift|swift_|_?objc_|outlined |type metadata|protocol witness|reabstraction thunk|thunk for|partial apply|merged |_+cxa_|_+gxx_|_+clang_|_+(?:scrt|acrt|vcrt|security_|report_gsfailure|GSHandler|chkstk|guard_|CRT|initterm|local_stdio|isa_available)|_?(?:start|_init|_fini|frame_dummy|register_tm_clones|deregister_tm_clones|__do_global_dtors_aux|__libc_csu_init|__libc_csu_fini|mainCRTStartup|wmainCRTStartup|WinMainCRTStartup|wWinMainCRTStartup|pre_c_init|pre_cpp_init|DllMainCRTStartup)$)/;

/** A function no symbol names, called by the address the decompiler gave it. */
const UNNAMED = /^(?:thunk_)?(?:FUN|sub|fcn|LAB)_[0-9a-fA-F]+$/;

function originFor(fn: Fn, name: string): Origin {
  if (fn.file) return LIBRARY_PACKAGE.test(fn.file) ? "libraries" : "yours";
  if (fn.kind === "thunk") return "imports";
  return RUNTIME_NAME.test(name) ? "runtime" : "yours";
}

const origins = new WeakMap<Fn, { readonly name: string; readonly origin: Origin }>();

export function originOf(fn: Fn, name: string): Origin {
  const known = origins.get(fn);
  if (known?.name === name) return known.origin;
  const origin = originFor(fn, name);
  origins.set(fn, { name, origin });
  return origin;
}

/** The source file a file row stands for: its tree path without the module or origin heading (`#yours/`) or the root's leading separator. */
export function rowFile(path: string): string {
  return path.replace(/^#module\/[^/]+\//, "").replace(/^#\w+\//, "").replace(/^\./, "");
}

/** A folder starts folded unless it's alone at its level; `flipped` holds the ones the user clicked away from that start. */
function openAt(path: string, flipped: ReadonlySet<string>, byDefault: boolean): boolean {
  return byDefault !== flipped.has(path);
}

export const SORT_LABEL: Readonly<Record<FnSort, string>> = { files: "By file", modules: "By module", address: "By address", name: "A–Z" };

export function nextSort(sort: FnSort): FnSort {
  switch (sort) {
    case "files":
      return "modules";
    case "modules":
      return "address";
    case "address":
      return "name";
    case "name":
      return "files";
    default: {
      const unhandled: never = sort;
      return unhandled;
    }
  }
}

/** The class or namespace a function belongs to, and its own name: `A::b`, `-[A b]` and `+[A b]` all split. */
export function splitOwner(name: string): { readonly owner: string; readonly member: string } | null {
  const objc = /^[-+]\[(\S+) (.+)\]$/.exec(name);
  if (objc?.[1] && objc[2]) return { owner: objc[1], member: objc[2] };
  const cut = name.lastIndexOf("::");
  if (cut <= 0 || cut + 2 >= name.length) return null;
  return { owner: name.slice(0, cut), member: name.slice(cut + 2) };
}

const byName = (nameOf: (addr: string) => string) => (a: Fn, b: Fn): number => nameOf(a.addr).localeCompare(nameOf(b.addr));

const MOVED_LIMIT = 16;

const orders = new WeakMap<readonly Fn[], { readonly names: ReadonlyMap<string, string>; readonly order: readonly Fn[] }>();

/** The addresses whose names differ between two snapshots, or null when too many changed to patch the order. */
function movedBetween(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): ReadonlySet<string> | null {
  const moved = new Set<string>();
  for (const [addr, name] of after) if (before.get(addr) !== name) moved.add(addr);
  for (const addr of before.keys()) if (!after.has(addr)) moved.add(addr);
  return moved.size > MOVED_LIMIT ? null : moved;
}

function insertSorted(order: Fn[], fn: Fn, compare: (a: Fn, b: Fn) => number): void {
  let low = 0;
  let high = order.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    const at = order[mid];
    if (at && compare(at, fn) <= 0) low = mid + 1;
    else high = mid;
  }
  order.splice(low, 0, fn);
}

/** The functions A to Z, sorted once per program; a rename moves only the renamed ones. */
export function nameOrder(fns: readonly Fn[], names: ReadonlyMap<string, string>, nameOf: (addr: string) => string): readonly Fn[] {
  const known = orders.get(fns);
  if (known?.names === names) return known.order;
  const compare = byName(nameOf);
  const moved = known ? movedBetween(known.names, names) : null;
  let order: readonly Fn[];
  if (known && moved) {
    const kept = known.order.filter((fn) => !moved.has(fn.addr));
    for (const fn of fns) if (moved.has(fn.addr)) insertSorted(kept, fn, compare);
    order = kept;
  } else {
    order = [...fns].sort(compare);
  }
  orders.set(fns, { names, order });
  return order;
}

const lowered = new WeakMap<Fn, { readonly name: string; readonly lower: string }>();

function lowerName(fn: Fn, name: string): string {
  const known = lowered.get(fn);
  if (known?.name === name) return known.lower;
  const lower = name.toLowerCase();
  lowered.set(fn, { name, lower });
  return lower;
}

type Placed = { readonly segments: readonly string[]; readonly leaf: TreeKind; readonly sep: string; readonly member: string };

/** Where a function sits in the tree: under its source file when the engine knows it, else under its namespaces and class. */
function place(fn: Fn, name: string): Placed | null {
  if (fn.file) {
    const segments = fn.file.split("/").filter(Boolean);
    const prefix = fn.file.replace(/\.[^./]+$/, "").replaceAll("/", ".");
    const member = name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length).replace(/^[.$]/, "") : name;
    return { segments, leaf: "file", sep: ".", member };
  }
  if (fn.kind !== "function") return null;
  const split = splitOwner(name);
  if (!split) return null;
  return { segments: split.owner.split("::").filter(Boolean), leaf: "class", sep: "::", member: split.member };
}

const placements = new WeakMap<Fn, { readonly name: string; readonly placed: Placed | null }>();

function placeOf(fn: Fn, name: string): Placed | null {
  const known = placements.get(fn);
  if (known?.name === name) return known.placed;
  const placed = place(fn, name);
  placements.set(fn, { name, placed });
  return placed;
}

type TreeNode = {
  readonly name: string;
  readonly path: string;
  readonly sep: string;
  tree: TreeKind;
  count: number;
  readonly children: Map<string, TreeNode>;
  readonly fns: { readonly fn: Fn; readonly member: string }[];
  kids: readonly TreeNode[];
};

function child(parent: TreeNode, name: string, sep: string): TreeNode {
  const found = parent.children.get(name);
  if (found) return found;
  const made: TreeNode = { name, path: parent.path ? `${parent.path}/${name}` : `${sep}${name}`, sep, tree: "folder", count: 0, children: new Map(), fns: [], kids: [] };
  parent.children.set(name, made);
  return made;
}

const FOLDERS_FIRST: Readonly<Record<TreeKind, number>> = { group: 0, folder: 0, class: 1, file: 1 };

const byTree = (a: TreeNode, b: TreeNode): number => FOLDERS_FIRST[a.tree] - FOLDERS_FIRST[b.tree] || a.name.localeCompare(b.name);

/** Sorts each level once, so folding and unfolding only walks what's open. */
function settle(node: TreeNode): void {
  node.kids = [...node.children.values()].sort(byTree);
  const byMember = (a: { readonly member: string }, b: { readonly member: string }): number => a.member.localeCompare(b.member);
  if (node.fns.some((entry, ix) => ix > 0 && byMember(node.fns[ix - 1] ?? entry, entry) > 0)) node.fns.sort(byMember);
  for (const kid of node.kids) settle(kid);
}

/** A folder holding only one other folder shows as one row, `com.google.android`, the way editors compact them. */
function compact(node: TreeNode): { readonly node: TreeNode; readonly name: string } {
  let at = node;
  let name = node.name;
  for (;;) {
    const only = at.kids.length === 1 ? at.kids[0] : undefined;
    if (at.tree !== "folder" || at.fns.length > 0 || !only || only.tree !== "folder") return { node: at, name };
    at = only;
    name = `${name}${at.sep}${at.name}`;
  }
}

type Decorate = (row: FnRow) => FnRow;

const same: Decorate = (row) => row;

function emit(node: TreeNode, depth: number, flipped: ReadonlySet<string>, out: FnRow[], alone: boolean, decorate: Decorate): void {
  const { node: shown, name } = compact(node);
  const open = openAt(shown.path, flipped, alone);
  const ext = shown.tree === "file" ? (shown.name.split(".").pop() ?? "").toLowerCase() : "";
  out.push({ kind: "node", path: shown.path, name, tree: shown.tree, ext, depth, count: shown.count, open });
  if (!open) return;
  const only = shown.kids.length === 1 && shown.fns.length === 0;
  for (const kid of shown.kids) emit(kid, depth + 1, flipped, out, only, decorate);
  for (const { fn, member } of shown.fns) out.push(decorate({ kind: "fn", fn, label: member, depth: depth + 1 }));
}

/** One origin's or module's functions as a sorted tree, before any folding. */
type Built = {
  readonly tops: readonly TreeNode[];
  readonly loose: readonly FnRow[];
  readonly unnamed: readonly FnRow[];
  readonly alone: boolean;
  readonly prefix: string;
  readonly depth: number;
};

/** One origin's functions, given A to Z, as a tree: packages and source files, or namespaces and classes, then the rest, with unnamed ones folded together. */
function build(fns: readonly Fn[], nameOf: (addr: string) => string, prefix: string, depth: number, bare: readonly string[] = []): Built {
  const root: TreeNode = { name: "", path: prefix, sep: "", tree: "folder", count: 0, children: new Map(), fns: [], kids: [] };
  for (const file of bare) {
    let at = root;
    const segments = file.split("/").filter(Boolean);
    segments.forEach((segment, ix) => {
      at = child(at, segment, ".");
      if (ix === segments.length - 1) at.tree = "file";
    });
  }
  const loose: Fn[] = [];
  const unnamed: Fn[] = [];
  for (const fn of fns) {
    const name = nameOf(fn.addr);
    const placed = placeOf(fn, name);
    if (!placed) {
      (UNNAMED.test(name) ? unnamed : loose).push(fn);
      continue;
    }
    let at = root;
    placed.segments.forEach((segment, ix) => {
      at = child(at, segment, placed.sep);
      at.count++;
      if (ix === placed.segments.length - 1) at.tree = placed.leaf;
    });
    at.fns.push({ fn, member: placed.member });
  }
  settle(root);
  const sortedLoose = [...loose.filter((fn) => fn.kind !== "thunk"), ...loose.filter((fn) => fn.kind === "thunk")];
  const sortedUnnamed = unnamed.map((fn) => ({ fn, at: BigInt(fn.addr) })).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return {
    tops: root.kids,
    loose: sortedLoose.map((fn): FnRow => ({ kind: "fn", fn, label: nameOf(fn.addr), depth })),
    unnamed: sortedUnnamed.map(({ fn }): FnRow => ({ kind: "fn", fn, label: nameOf(fn.addr), depth: depth + 1 })),
    alone: root.kids.length + loose.length + (unnamed.length > 0 ? 1 : 0) === 1,
    prefix,
    depth,
  };
}

function emitBuilt(built: Built, flipped: ReadonlySet<string>, decorate: Decorate, out: FnRow[]): void {
  for (const top of built.tops) emit(top, built.depth, flipped, out, built.alone, decorate);
  for (const row of built.loose) out.push(decorate(row));
  if (built.unnamed.length === 0) return;
  const path = `${built.prefix}/#unnamed`;
  const open = openAt(path, flipped, built.alone);
  out.push({ kind: "node", path, name: t("workbench.side.unnamed"), tree: "folder", ext: "", depth: built.depth, count: built.unnamed.length, open });
  if (open) for (const row of built.unnamed) out.push(decorate(row));
}

/** A heading's tree is only built the first time it's opened. */
type Group = { readonly path: string; readonly label: string; readonly count: number; readonly startsOpen: boolean; readonly body: () => Built; readonly decorate: Decorate };

/** The function list before folding: flat rows, or groups whose trees fold without being rebuilt. */
export type FnTree =
  | { readonly kind: "flat"; readonly rows: readonly FnRow[] }
  | { readonly kind: "groups"; readonly heads: boolean; readonly groups: readonly Group[] };

function lazy(make: () => Built): () => Built {
  let built: Built | null = null;
  return () => (built ??= make());
}

function groupBy<K, V>(items: readonly V[], key: (item: V) => K): Map<K, V[]> {
  const groups = new Map<K, V[]>();
  for (const item of items) {
    const at = key(item);
    const list = groups.get(at);
    if (list) list.push(item);
    else groups.set(at, [item]);
  }
  return groups;
}

/** Your code first, then libraries, imports and runtime code, each under its own folded heading; Your code starts open when it's the only way in. */
function fileTree(fns: readonly Fn[], nameOf: (addr: string) => string, yoursOpen: boolean, bare: readonly string[]): FnTree {
  const byOrigin = groupBy(fns, (fn) => originOf(fn, nameOf(fn.addr)));
  const bareBy = groupBy(bare, (file): Origin => (LIBRARY_PACKAGE.test(file) ? "libraries" : "yours"));
  const origins = ORIGINS.filter((origin) => byOrigin.has(origin) || bareBy.has(origin));
  if (origins.length <= 1) return { kind: "groups", heads: false, groups: [{ path: "", label: "", count: fns.length, startsOpen: true, body: lazy(() => build(fns, nameOf, "", 0, bare)), decorate: same }] };
  return {
    kind: "groups",
    heads: true,
    groups: origins.map((origin): Group => {
      const list = byOrigin.get(origin) ?? [];
      const path = `#${origin}`;
      return { path, label: t(ORIGIN_LABEL[origin]), count: list.length, startsOpen: yoursOpen && origin === "yours", body: lazy(() => build(list, nameOf, path, 0, bareBy.get(origin) ?? [])), decorate: same };
    }),
  };
}
/** Where a search match lives, so a flat result list still says which package or class, and whether it's your code. */
function whereOf(fn: Fn, name: string): string {
  const origin = originOf(fn, name);
  const owner = fn.file ? fn.file.replace(/\/[^/]*$/, "").replaceAll("/", ".") : (splitOwner(name)?.owner ?? "");
  const label = t(ORIGIN_LABEL[origin]);
  return owner ? `${owner} · ${label.toLowerCase()}` : label;
}

const IMPORTS = "Imports";
const UNMAPPED = "Unmapped";

function moduleOf(fn: Fn, modules: FunctionModules): string {
  return modules.get(fn.addr)?.name ?? (fn.kind === "thunk" ? IMPORTS : UNMAPPED);
}

/** A module's heading as shown: the two catch-all groups read in the interface language, real module names as they are. */
function moduleLabel(name: string): string {
  if (name === IMPORTS) return t("workbench.side.module.imports");
  return name === UNMAPPED ? t("workbench.side.module.unmapped") : name;
}

/** Where a search match lives when grouped by module: the module, whether it's a guess, then its file or owner. */
function moduleWhere(fn: Fn, name: string, modules: FunctionModules): string {
  const guessed = modules.get(fn.addr)?.evidence === "layout" ? ` · ${t("workbench.side.guessed")}` : "";
  const owner = fn.file ?? splitOwner(name)?.owner;
  return `${moduleLabel(moduleOf(fn, modules))}${guessed}${owner ? ` · ${owner}` : ""}`;
}

/** One folded heading per module, A to Z with Imports and Unmapped last, each holding the usual file and class tree. */
function moduleTree(fns: readonly Fn[], nameOf: (addr: string) => string, modules: FunctionModules): FnTree {
  const groups = groupBy(fns, (fn) => moduleOf(fn, modules));
  const last = (name: string): number => (name === IMPORTS ? 1 : name === UNMAPPED ? 2 : 0);
  const ordered = [...groups.entries()].sort(([a], [b]) => last(a) - last(b) || a.localeCompare(b));
  const decorate: Decorate = (row) => {
    const module = row.kind === "fn" ? modules.get(row.fn.addr) : undefined;
    return row.kind === "fn" && module ? { ...row, module } : row;
  };
  return {
    kind: "groups",
    heads: true,
    groups: ordered.map(([name, list]): Group => {
      const path = `#module/${name}`;
      return { path, label: moduleLabel(name), count: list.length, startsOpen: false, body: lazy(() => build(list, nameOf, path, 0)), decorate };
    }),
  };
}

export type FnTreeOptions = {
  readonly nameOf: (addr: string) => string;
  /** Your renames by address, so the A to Z order is kept between renames instead of sorted again. */
  readonly names: ReadonlyMap<string, string>;
  readonly query: string;
  readonly show: FnShow;
  readonly sort: FnSort;
  /** Which module each function belongs to, for grouping by module. */
  readonly modules?: FunctionModules;
  /** Your code starts open, for a binary with no source files to start from. */
  readonly yoursOpen?: boolean;
  /** Decompiled files with no functions of their own (Android R classes, interfaces, constants), listed under their package. */
  readonly bareFiles?: readonly string[];
};

/** The function list filtered and grouped, ready to fold: as a file or module tree, or sorted flat. */
export function functionTree(fns: readonly Fn[], options: FnTreeOptions): FnTree {
  const { nameOf, names, query, show, sort, yoursOpen = false, bareFiles = [] } = options;
  const modules = sort === "modules" ? (options.modules ?? new Map<string, FunctionModule>()) : undefined;
  const needle = query.trim().toLowerCase();
  const shown = nameOrder(fns, names, nameOf).filter((fn) => {
    if (show === "renamed" && !names.has(fn.addr)) return false;
    if (show === "imports" && fn.kind !== "thunk") return false;
    if (show === "yours" && originOf(fn, nameOf(fn.addr)) !== "yours") return false;
    return !needle || lowerName(fn, nameOf(fn.addr)).includes(needle) || fn.addr.includes(needle) || (fn.file?.toLowerCase().includes(needle) ?? false) || (modules ? moduleOf(fn, modules).toLowerCase().includes(needle) : false);
  });
  const flat = (list: readonly Fn[]): FnTree => ({ kind: "flat", rows: list.map((fn) => ({ kind: "fn", fn, label: nameOf(fn.addr), depth: 0 })) });
  if (sort === "address") return flat([...shown].sort((a, b) => (BigInt(a.addr) < BigInt(b.addr) ? -1 : 1)));
  if (sort === "name") return flat(shown);
  if (needle && modules) {
    return { kind: "flat", rows: [...shown].sort((a, b) => moduleOf(a, modules).localeCompare(moduleOf(b, modules))).map((fn) => ({ kind: "fn", fn, label: nameOf(fn.addr), depth: 0, where: moduleWhere(fn, nameOf(fn.addr), modules) })) };
  }
  if (needle) {
    const yours = (fn: Fn): boolean => originOf(fn, nameOf(fn.addr)) === "yours";
    return { kind: "flat", rows: [...shown.filter(yours), ...shown.filter((fn) => !yours(fn))].map((fn) => ({ kind: "fn", fn, label: nameOf(fn.addr), depth: 0, where: whereOf(fn, nameOf(fn.addr)) })) };
  }
  if (modules) return moduleTree(shown, nameOf, modules);
  const bare = show === "all" ? bareFiles : show === "yours" ? bareFiles.filter((file) => !LIBRARY_PACKAGE.test(file)) : [];
  return fileTree(shown, nameOf, yoursOpen, bare);
}

/** The rows the sidebar draws: only the open parts of the tree are walked. */
export function treeRows(tree: FnTree, flipped: ReadonlySet<string>): readonly FnRow[] {
  switch (tree.kind) {
    case "flat":
      return tree.rows;
    case "groups": {
      const out: FnRow[] = [];
      for (const group of tree.groups) {
        if (!tree.heads) {
          emitBuilt(group.body(), flipped, group.decorate, out);
          continue;
        }
        const open = openAt(group.path, flipped, group.startsOpen);
        out.push({ kind: "node", path: group.path, name: group.label, tree: "group", ext: "", depth: 0, count: group.count, open });
        if (open) emitBuilt(group.body(), flipped, group.decorate, out);
      }
      return out;
    }
    default: {
      const unhandled: never = tree;
      return unhandled;
    }
  }
}

/** The function list as the sidebar draws it: filtered, then as a file or module tree, or sorted flat. */
export function functionRows(fns: readonly Fn[], options: FnTreeOptions & {
  /** Groups and folders the user clicked away from how they start. */
  readonly flipped: ReadonlySet<string>;
}): readonly FnRow[] {
  return treeRows(functionTree(fns, options), options.flipped);
}

export type SourceNode = {
  readonly path: string;
  readonly name: string;
  readonly depth: number;
  readonly folder: boolean;
  readonly ext: string;
  /** The path as the binary spells it; empty for folders. */
  readonly full: string;
};

const SOURCE = /(?:^|[\s"'(])((?:\/|[A-Za-z]:\\|\.{0,2}\/)?(?:[\w.@+-]+\/)+[\w.@+-]+\.(?:swift|mm|m|c|cc|cpp|cxx|h|hh|hpp|metal|rs|go|kt|java))(?=$|[\s"':),])/;

/** Source file paths that compilers leave in a binary's strings (asserts, logging, #file), deduplicated. */
export function sourcePaths(strings: readonly string[]): readonly string[] {
  const found = new Set<string>();
  for (const text of strings) {
    const match = SOURCE.exec(text);
    if (match?.[1]) found.add(match[1].replace(/\\/g, "/"));
  }
  return [...found];
}

function commonDir(paths: readonly (readonly string[])[]): number {
  const first = paths[0];
  if (!first) return 0;
  let depth = 0;
  while (depth < first.length - 1 && paths.every((parts) => parts.length - 1 > depth && parts[depth] === first[depth])) depth++;
  return depth;
}

/** The paths as a tree, the shared build-machine prefix dropped, folders before files, open folders expanded. */
export function sourceTree(paths: readonly string[], closed: ReadonlySet<string>): readonly SourceNode[] {
  const split = paths.map((path) => path.split("/").filter(Boolean));
  const keep = Math.max(0, commonDir(split) - 1);
  const files = split.map((parts) => parts.slice(keep));
  const nodes = new Map<string, SourceNode>();
  files.forEach((parts, ix) => {
    parts.forEach((name, depth) => {
      const path = parts.slice(0, depth + 1).join("/");
      const folder = depth < parts.length - 1;
      if (!nodes.has(path)) nodes.set(path, { path, name, depth, folder, ext: folder ? "" : (name.split(".").pop() ?? "").toLowerCase(), full: folder ? "" : (paths[ix] ?? "") });
    });
  });
  const sorted = [...nodes.values()].sort((a, b) => {
    const pa = a.path.split("/");
    const pb = b.path.split("/");
    for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
      if (pa[i] === pb[i]) continue;
      const aFolder = i < pa.length - 1 || a.folder;
      const bFolder = i < pb.length - 1 || b.folder;
      if (aFolder !== bFolder) return aFolder ? -1 : 1;
      return (pa[i] ?? "").localeCompare(pb[i] ?? "");
    }
    return pa.length - pb.length;
  });
  return sorted.filter((node) => ![...closed].some((dir) => node.path.startsWith(`${dir}/`)));
}

const LOGOS: Readonly<Record<string, string>> = {
  swift: "lang-swift", m: "lang-objc", mm: "lang-objcpp", c: "lang-c", cc: "lang-cpp", cpp: "lang-cpp", cxx: "lang-cpp",
  h: "lang-h", hh: "lang-hpp", hpp: "lang-hpp", metal: "lang-metal", rs: "lang-rust", go: "lang-go", kt: "lang-kotlin", java: "lang-java", xml: "lang-xml", json: "lang-json",
};

export function logoFor(ext: string): string {
  return LOGOS[ext] ?? "lang-plist";
}
