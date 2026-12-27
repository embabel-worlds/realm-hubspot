// Checks what the realm ships in dist/ against wasm/handlers.ts, which the host builds at install:
//  - Node can strip the source's types, which is all the host does to them;
//  - dist/manifest.json, written by hand, says of each method what the source says: its description
//    (the first paragraph of its doc comment) and the JSON Schemas of its first argument and result;
//  - dist/ holds nothing else in git.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { isDeepStrictEqual } from "node:util";
import ts from "typescript";

const SOURCE = "wasm/handlers.ts";
const MANIFEST = "dist/manifest.json";
const problems = [];

try {
  stripTypeScriptTypes(readFileSync(SOURCE, "utf8"));
} catch (error) {
  problems.push(`${SOURCE} does not strip: ${error.message}`);
}

const { config } = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
const { options } = ts.parseJsonConfigFileContent(config, ts.sys, ".");
const program = ts.createProgram([SOURCE], options);
const checker = program.getTypeChecker();

/** The JSON Schema of a type. Throws on a kind no method uses yet, so a new one is added here on purpose. */
function schemaOf(type) {
  const { flags } = type;
  if (flags & ts.TypeFlags.String) return { type: "string" };
  if (flags & ts.TypeFlags.Number) return { type: "number" };
  if (flags & ts.TypeFlags.Boolean) return { type: "boolean" };
  if (type.isUnion()) {
    const nullable = type.types.some((member) => member.flags & ts.TypeFlags.Null);
    const inner = schemaOf(checker.getNonNullableType(type));
    return nullable ? { ...inner, type: [inner.type, "null"] } : inner;
  }
  if (checker.isArrayType(type)) return { type: "array", items: schemaOf(checker.getTypeArguments(type)[0]) };
  if (flags & ts.TypeFlags.Object && !type.getCallSignatures().length) {
    const properties = {};
    const required = [];
    for (const property of type.getProperties()) {
      properties[property.name] = schemaOf(checker.getNonNullableType(checker.getTypeOfSymbol(property)));
      if (!(property.flags & ts.SymbolFlags.Optional)) required.push(property.name);
    }
    const values = type.getStringIndexType();
    return {
      type: "object",
      properties,
      ...(required.length ? { required } : {}),
      ...(values ? { additionalProperties: schemaOf(values) } : {}),
    };
  }
  throw new Error(`no JSON Schema for type '${checker.typeToString(type)}': add it to scripts/check-dist.mjs`);
}

function firstParagraph(symbol) {
  return ts.displayPartsToString(symbol.getDocumentationComment(checker)).split(/\n\s*\n/)[0].replace(/\s+/g, " ").trim();
}

/** What the manifest should say of every public method of a class, its inherited ones included. */
function methodsOf(symbol) {
  return checker.getDeclaredTypeOfSymbol(symbol).getProperties().filter((member) => {
    const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
    return member.flags & ts.SymbolFlags.Method && !(ts.getCombinedModifierFlags(member.valueDeclaration) & hidden);
  }).map((member) => {
    const [signature] = checker.getTypeOfSymbol(member).getCallSignatures();
    const [argument] = signature.getParameters();
    const returned = signature.getReturnType();
    return {
      name: member.name,
      description: firstParagraph(member),
      inputSchema: argument ? schemaOf(checker.getNonNullableType(checker.getTypeOfSymbol(argument))) : { type: "object", properties: {} },
      outputSchema: schemaOf(checker.getAwaitedType(returned) ?? returned),
    };
  });
}

const { entries } = JSON.parse(readFileSync(MANIFEST, "utf8"));
const exported = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(SOURCE)));
const listed = new Set(entries.map((entry) => entry.className));
if (!listed.size) problems.push(`${MANIFEST} lists no methods`);
for (const className of listed) {
  const symbol = exported.find((candidate) => candidate.name === className);
  if (!symbol) {
    problems.push(`${MANIFEST} names ${className}, which ${SOURCE} does not export`);
    continue;
  }
  const inSource = new Map(methodsOf(symbol).map((method) => [method.name, method]));
  const inManifest = new Map(entries.filter((entry) => entry.className === className).map((entry) => [entry.name, entry]));
  for (const name of new Set([...inSource.keys(), ...inManifest.keys()])) {
    const method = inSource.get(name);
    const entry = inManifest.get(name);
    if (!method || !entry) {
      problems.push(`${className}.${name} is only in ${method ? SOURCE : MANIFEST}`);
      continue;
    }
    for (const field of ["description", "inputSchema", "outputSchema"]) {
      if (!isDeepStrictEqual(entry[field], method[field])) {
        problems.push(`${className}.${name}: ${field} in ${MANIFEST} should be\n  ${JSON.stringify(method[field])}`);
      }
    }
  }
}

/** Whether the manifest lists the class or one it extends, as `Contact` extends `HubSpotContact`. */
function isListed(type) {
  return listed.has(type.symbol.name) || checker.getBaseTypes(type).some(isListed);
}
for (const symbol of exported) {
  if (symbol.flags & ts.SymbolFlags.Class && !isListed(checker.getDeclaredTypeOfSymbol(symbol))) {
    problems.push(`${SOURCE} exports ${symbol.name}, which ${MANIFEST} lists no methods of`);
  }
}

const others = execFileSync("git", ["ls-files", "-z", "--", "dist"], { encoding: "utf8" })
  .split("\0").filter((file) => file && file !== MANIFEST);
if (others.length) problems.push(`dist/ should hold only its manifest in git, not:\n  ${others.join("\n  ")}`);

if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
} else {
  console.log(`${MANIFEST} matches ${SOURCE} (${entries.length} methods).`);
}
