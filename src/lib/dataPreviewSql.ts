import { ErrorCode, McpError } from "./errors.js";

/** ADT data preview compiles SQL as ABAP source. A source line cannot exceed
 *  255 characters; a longer line is rejected with a misleading SELECT error. */
export const DATA_PREVIEW_LINE_LIMIT = 255;
export const DATA_PREVIEW_ROW_LIMIT = 1000;

export type PreparedDataPreviewSql = {
  sql: string;
  rowNumber: number;
  rewrites: string[];
};

const IDENT = String.raw`(?:\/(?:[A-Za-z0-9_]+\/)+[A-Za-z0-9_]+|[A-Za-z_][A-Za-z0-9_]*)`;
const DOT_FIELD = new RegExp(
  String.raw`(^|[^A-Za-z0-9_\/~])(${IDENT})\.([A-Za-z_][A-Za-z0-9_]*)\b`,
  "g",
);

export function prepareDataPreviewSql(
  sqlQuery: string,
  rowNumber = 100,
): PreparedDataPreviewSql {
  if (typeof sqlQuery !== "string" || !sqlQuery.trim())
    throw new McpError(ErrorCode.InvalidParams, "sqlQuery is required");
  let sql = sqlQuery.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim();
  const rewrites: string[] = [];
  let rows = clampRows(rowNumber);

  const stripped = stripTrailingSemicolons(sql);
  if (stripped !== sql) {
    sql = stripped;
    rewrites.push("removed trailing semicolon");
  }

  const uncommented = stripSqlComments(sql);
  if (uncommented !== sql) {
    sql = mapOutsideStrings(uncommented, (chunk) =>
      chunk.replace(/[ \t]{2,}/g, " "),
    )
      .replace(/\n{2,}/g, "\n")
      .trim();
    rewrites.push("removed SQL comments");
  }

  const dotted = rewriteDotQualification(sql);
  if (dotted !== sql) {
    sql = dotted;
    rewrites.push("rewrote alias.field to alias~field");
  }

  const singled = rewriteSelectSingle(sql);
  if (singled.changed) {
    sql = singled.sql;
    rows = Math.min(rows, 1);
    rewrites.push("rewrote SELECT SINGLE to SELECT with rowNumber 1");
  }

  const upTo = rewriteUpToRows(sql);
  if (upTo.limit !== undefined) {
    sql = upTo.sql;
    rows = Math.min(rows, upTo.limit);
    rewrites.push(`mapped UP TO ${upTo.limit} ROWS to rowNumber`);
  }

  const limited = rewriteLimit(sql);
  if (limited.offset !== undefined)
    throw new McpError(
      ErrorCode.InvalidParams,
      "ADT data preview has no OFFSET. Filter with WHERE on key fields, then set rowNumber.",
    );
  if (limited.limit !== undefined) {
    sql = limited.sql;
    rows = Math.min(rows, limited.limit);
    rewrites.push(`mapped LIMIT ${limited.limit} to rowNumber`);
  }

  const sorted = rewriteSortDirections(sql);
  if (sorted !== sql) {
    sql = sorted;
    rewrites.push("rewrote ASC/DESC to ASCENDING/DESCENDING");
  }

  const beforeWrap = sql;
  sql = wrapDataPreviewSql(sql);
  if (sql !== beforeWrap) rewrites.push("wrapped lines to 255 characters");

  if (!sql.trim())
    throw new McpError(
      ErrorCode.InvalidParams,
      "sqlQuery is empty after rewrite",
    );
  return { sql, rowNumber: rows, rewrites };
}

export function wrapDataPreviewSql(
  sql: string,
  max = DATA_PREVIEW_LINE_LIMIT,
): string {
  return sql
    .replace(/\r\n/g, "\n")
    .split("\n")
    .flatMap((line) => wrapLine(line, max))
    .join("\n");
}

export function explainDataPreviewFailure(
  sapMessage: string,
  originalSql: string,
  executedSql: string,
): string {
  const hints: string[] = [];
  const longLine = executedSql
    .split(/\r?\n/)
    .find((line) => line.length > DATA_PREVIEW_LINE_LIMIT);
  if (longLine)
    hints.push(
      `ADT data preview rejects a line longer than ${DATA_PREVIEW_LINE_LIMIT} characters; this statement still has a ${longLine.length}-character line.`,
    );
  if (
    /仅允许一个 SELECT|only one SELECT|Maximum number of character exceeds 255|无效查询字符串/i.test(
      sapMessage,
    )
  )
    hints.push(
      "ADT data preview often uses this message for a parse failure. JOIN fields must use alias~field, each line must be at most 255 characters, and only one SELECT is allowed.",
    );
  if (/"DESC" is not allowed/i.test(sapMessage))
    hints.push("Use DESCENDING instead of DESC.");
  if (/"ASC" is not allowed/i.test(sapMessage))
    hints.push("Use ASCENDING instead of ASC.");
  if (/"LIMIT" is invalid/i.test(sapMessage))
    hints.push("Cap rows with rowNumber; ADT data preview has no LIMIT.");
  if (/CX_SY_STRUCT_COMP_NAME/.test(sapMessage))
    hints.push(
      "SELECT SINGLE is not supported by data preview; use SELECT with rowNumber 1.",
    );
  if (/must be escaped using "@"/i.test(sapMessage))
    hints.push(
      "FOR ALL ENTRIES and host variables are not available in data preview.",
    );
  if (originalSql !== executedSql)
    hints.push("The executed SQL was rewritten for ADT data preview.");
  return hints.length ? `${sapMessage} ${hints.join(" ")}` : sapMessage;
}

function clampRows(rowNumber: number): number {
  if (!Number.isInteger(rowNumber) || rowNumber < 1)
    throw new McpError(
      ErrorCode.InvalidParams,
      "rowNumber must be an integer from 1 to 1000",
    );
  return Math.min(rowNumber, DATA_PREVIEW_ROW_LIMIT);
}

function stripTrailingSemicolons(sql: string): string {
  return sql.replace(/;+\s*$/g, "").trim();
}

function stripSqlComments(sql: string): string {
  return mapOutsideStrings(sql, (chunk) =>
    chunk.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, ""),
  );
}

function rewriteDotQualification(sql: string): string {
  return mapOutsideStrings(sql, (chunk) => {
    let current = chunk;
    for (let i = 0; i < 8; i++) {
      const next = current.replace(DOT_FIELD, "$1$2~$3");
      if (next === current) return current;
      current = next;
    }
    return current;
  });
}

function rewriteSelectSingle(sql: string): { sql: string; changed: boolean } {
  const next = sql.replace(/^\s*SELECT\s+SINGLE\b/i, "SELECT");
  return { sql: next, changed: next !== sql };
}

function rewriteUpToRows(sql: string): { sql: string; limit?: number } {
  let limit: number | undefined;
  const next = mapOutsideStrings(sql, (chunk) =>
    chunk.replace(/\bUP\s+TO\s+(\d+)\s+ROWS\b/gi, (_, n: string) => {
      limit = Math.min(Number(n), DATA_PREVIEW_ROW_LIMIT);
      return "";
    }),
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return limit === undefined ? { sql } : { sql: next, limit };
}

function rewriteLimit(sql: string): {
  sql: string;
  limit?: number;
  offset?: number;
} {
  const match = matchOutsideStrings(
    sql,
    /\s+LIMIT\s+(\d+)(?:\s+OFFSET\s+(\d+))?\s*$/i,
  );
  if (!match) return { sql };
  return {
    sql: sql.slice(0, match.index).trim(),
    limit: Math.min(Number(match[1]), DATA_PREVIEW_ROW_LIMIT),
    offset: match[2] === undefined ? undefined : Number(match[2]),
  };
}

function rewriteSortDirections(sql: string): string {
  const orderAt = lastKeywordIndex(sql, "ORDER BY");
  if (orderAt < 0) return sql;
  const head = sql.slice(0, orderAt);
  const tail = mapOutsideStrings(sql.slice(orderAt), (chunk) =>
    chunk
      .replace(/\bDESC\b(?!ENDING)/gi, "DESCENDING")
      .replace(/\bASC\b(?!ENDING)/gi, "ASCENDING"),
  );
  return head + tail;
}

function wrapLine(line: string, max: number): string[] {
  if (line.length <= max) return [line];
  const parts: string[] = [];
  let rest = line;
  while (rest.length > max) {
    let breakAt = -1;
    let inString = false;
    for (let i = 0; i < rest.length && i < max; i++) {
      const ch = rest[i];
      if (ch === "'") {
        if (inString && rest[i + 1] === "'") {
          i++;
          continue;
        }
        inString = !inString;
        continue;
      }
      if (!inString && /\s/.test(ch)) breakAt = i;
    }
    if (breakAt <= 0)
      throw new McpError(
        ErrorCode.InvalidParams,
        `SQL token exceeds ${max} characters and cannot be wrapped for ADT data preview`,
      );
    parts.push(rest.slice(0, breakAt).trimEnd());
    rest = rest.slice(breakAt).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

function mapOutsideStrings(
  sql: string,
  map: (chunk: string) => string,
): string {
  let out = "";
  for (const part of splitSqlStrings(sql))
    out += part.inString ? part.text : map(part.text);
  return out;
}

function matchOutsideStrings(
  sql: string,
  pattern: RegExp,
): (RegExpMatchArray & { index: number }) | undefined {
  let offset = 0;
  let found: (RegExpMatchArray & { index: number }) | undefined;
  for (const part of splitSqlStrings(sql)) {
    if (!part.inString) {
      const match = part.text.match(pattern);
      if (match && match.index !== undefined)
        found = Object.assign(match, { index: offset + match.index });
    }
    offset += part.text.length;
  }
  return found;
}

function lastKeywordIndex(sql: string, keyword: string): number {
  const pattern = new RegExp(String.raw`\b${keyword}\b`, "gi");
  let found = -1;
  let offset = 0;
  for (const part of splitSqlStrings(sql)) {
    if (!part.inString) {
      let match: RegExpExecArray | null;
      pattern.lastIndex = 0;
      while ((match = pattern.exec(part.text))) found = offset + match.index;
    }
    offset += part.text.length;
  }
  return found;
}

function splitSqlStrings(
  sql: string,
): Array<{ text: string; inString: boolean }> {
  const parts: Array<{ text: string; inString: boolean }> = [];
  let i = 0;
  while (i < sql.length) {
    if (sql[i] === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      parts.push({ text: sql.slice(i, j), inString: true });
      i = j;
      continue;
    }
    let j = i + 1;
    while (j < sql.length && sql[j] !== "'") j++;
    parts.push({ text: sql.slice(i, j), inString: false });
    i = j;
  }
  return parts;
}
