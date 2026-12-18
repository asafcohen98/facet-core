import ts from 'typescript';
import { withCompilerOptions, type ComponentDoc } from 'react-docgen-typescript';
import type { ComponentContract, ContractsFile, EventContract, Param, Prop, PropType } from './types';

export interface ExtractOptions {
  /** The library's entry module (its `index.ts`): only components it exports are extracted. */
  readonly entry: string;
  readonly library: string;
  readonly libraryVersion: string;
  /** Extra compiler options (merged over strict defaults). */
  readonly compilerOptions?: ts.CompilerOptions;
}

const COMPILER_DEFAULTS: ts.CompilerOptions = {
  jsx: ts.JsxEmit.ReactJSX,
  strict: true,
  esModuleInterop: true,
  skipLibCheck: true,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  target: ts.ScriptTarget.ES2022,
  noEmit: true,
};

/** Nested object shapes deeper than this are recorded as `unknown` (contracts are for binding, not type checking). */
const MAX_DEPTH = 4;

/**
 * Extract the contracts of every component the entry module exports.
 * react-docgen-typescript finds the components and reads their docs, defaults and required flags;
 * the TypeScript checker (same program) resolves each prop's full shape, which react-docgen reports
 * only as a type name (`HostRow[]`).
 */
export function extractContracts(opts: ExtractOptions): ContractsFile {
  const compilerOptions = { ...COMPILER_DEFAULTS, ...opts.compilerOptions };
  const program = ts.createProgram([opts.entry], compilerOptions);
  const checker = program.getTypeChecker();
  const parser = withCompilerOptions(compilerOptions, {
    savePropValueAsString: true,
    shouldExtractLiteralValuesFromEnum: true,
    shouldRemoveUndefinedFromOptional: true,
  });
  const docs = parser.parseWithProgramProvider([opts.entry], () => program);

  const source = program.getSourceFile(opts.entry);
  if (!source) throw new Error(`entry not found: ${opts.entry}`);
  const moduleSymbol = checker.getSymbolAtLocation(source);
  if (!moduleSymbol) throw new Error(`entry is not a module: ${opts.entry}`);

  const exported = new Map<string, ts.Symbol>();
  for (const sym of checker.getExportsOfModule(moduleSymbol)) {
    const target = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym;
    exported.set(sym.name, target);
  }

  const components: ComponentContract[] = [];
  for (const doc of docs) {
    const sym = exported.get(doc.displayName);
    if (!sym?.valueDeclaration) continue; // type-only export (e.g. a union alias), not a component
    const type = checker.getTypeOfSymbolAtLocation(sym, sym.valueDeclaration);
    const signature = type.getCallSignatures()[0];
    const propsParam = signature?.getParameters()[0];
    if (!signature || !propsParam || !isComponent(doc.displayName, signature, checker, sym.valueDeclaration)) continue;
    const propsType = checker.getTypeOfSymbolAtLocation(propsParam, sym.valueDeclaration);
    components.push(componentContract(doc, propsType, checker, sym.valueDeclaration));
  }
  components.sort((a, b) => a.name.localeCompare(b.name));
  return { version: 1, library: opts.library, libraryVersion: opts.libraryVersion, components };
}

function componentContract(doc: ComponentDoc, propsType: ts.Type, checker: ts.TypeChecker, at: ts.Node): ComponentContract {
  const props: Prop[] = [];
  const events: EventContract[] = [];
  for (const propSym of checker.getPropertiesOfType(propsType)) {
    const info = Object.hasOwn(doc.props, propSym.name) ? doc.props[propSym.name] : undefined;
    if (!info) continue; // react-docgen skips inherited DOM props; so do we
    const type = toPropType(checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(propSym, at)), checker, at, 0);
    const description = (info.description ?? "").trim() || undefined;
    if (type.kind === 'function') {
      events.push({ name: propSym.name, params: type.params, required: info.required, ...(description ? { description } : {}) });
      continue;
    }
    const def = info.defaultValue as { value?: unknown } | null | undefined;
    props.push({
      name: propSym.name,
      type,
      required: info.required,
      ...(description ? { description } : {}),
      ...(def && def.value !== undefined ? { default: String(def.value) } : {}),
    });
  }
  const description = (doc.description ?? "").trim() || undefined;
  return { name: doc.displayName, ...(description ? { description } : {}), props, events, sources: ['typescript'] };
}

export function toPropType(type: ts.Type, checker: ts.TypeChecker, at: ts.Node, depth: number): PropType {
  const raw = checker.typeToString(type);
  const flags = type.getFlags();

  if (type.isUnion()) {
    const members = type.types.filter((t) => !(t.getFlags() & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)));
    if (members.length > 0 && members.every((t) => t.getFlags() & ts.TypeFlags.BooleanLiteral)) return { kind: 'boolean' };
    if (members.length > 0 && members.every((t) => t.isStringLiteral())) {
      return { kind: 'string', enum: members.map((t) => (t as ts.StringLiteralType).value) };
    }
    if (members.length > 0 && members.every((t) => t.isNumberLiteral())) {
      return { kind: 'number', enum: members.map((t) => (t as ts.NumberLiteralType).value) };
    }
    const only = members.length === 1 ? members[0] : undefined;
    if (only) return toPropType(only, checker, at, depth);
    // Functions with optional chaining come through as unions with undefined; handled above.
    return { kind: 'unknown', raw };
  }
  if (flags & ts.TypeFlags.StringLike) return type.isStringLiteral() ? { kind: 'string', enum: [type.value] } : { kind: 'string' };
  if (flags & ts.TypeFlags.NumberLike) return type.isNumberLiteral() ? { kind: 'number', enum: [type.value] } : { kind: 'number' };
  if (flags & ts.TypeFlags.BooleanLike) return { kind: 'boolean' };

  const call = type.getCallSignatures()[0];
  if (call) {
    const params: Param[] = call.getParameters().map((p) => ({
      name: p.name,
      type: toPropType(checker.getTypeOfSymbolAtLocation(p, at), checker, at, depth + 1),
    }));
    return { kind: 'function', params };
  }

  if (checker.isArrayType(type) || checker.isTupleType(type)) {
    const item = checker.getTypeArguments(type as ts.TypeReference)[0];
    return item ? { kind: 'array', items: toPropType(item, checker, at, depth + 1) } : { kind: 'unknown', raw };
  }

  if (flags & ts.TypeFlags.Object && depth < MAX_DEPTH && isPlainShape(type)) {
    const props: Prop[] = checker.getPropertiesOfType(type).map((p) => {
      const optional = (p.getFlags() & ts.SymbolFlags.Optional) !== 0;
      const description = ts.displayPartsToString(p.getDocumentationComment(checker)).trim() || undefined;
      return {
        name: p.name,
        type: toPropType(checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(p, at)), checker, at, depth + 1),
        required: !optional,
        ...(description ? { description } : {}),
      };
    });
    const name = type.aliasSymbol?.name ?? type.getSymbol()?.name;
    return { kind: 'object', ...(name && name !== '__type' && name !== '__object' ? { name } : {}), props };
  }
  return { kind: 'unknown', raw };
}

/**
 * A function component: PascalCase name whose single props argument is an object.
 * react-docgen also reports helpers such as `formatRelative`; their names and arguments rule them out.
 * (The return type is not checked: it depends on the library's React typings being resolvable.)
 */
function isComponent(name: string, signature: ts.Signature, checker: ts.TypeChecker, at: ts.Node): boolean {
  const first = signature.getParameters()[0];
  if (!/^[A-Z]/.test(name) || !first || signature.getParameters().length > 2) return false;
  const t = checker.getTypeOfSymbolAtLocation(first, at);
  return (t.getFlags() & ts.TypeFlags.Object) !== 0 && t.getCallSignatures().length === 0;
}

/** An interface or type literal declared in user code: not a React node, DOM type or class instance. */
function isPlainShape(type: ts.Type): boolean {
  const decls = type.getSymbol()?.getDeclarations() ?? [];
  if (decls.length === 0) return false;
  return decls.every(
    (d) =>
      (ts.isInterfaceDeclaration(d) || ts.isTypeLiteralNode(d)) && !d.getSourceFile().fileName.includes('/node_modules/'),
  );
}
