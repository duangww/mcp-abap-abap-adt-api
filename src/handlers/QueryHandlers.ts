import { stringify } from "../lib/results.js";
import {
  explainDataPreviewFailure,
  prepareDataPreviewSql,
} from "../lib/dataPreviewSql.js";
import { ErrorCode, McpError, safeError } from "../lib/errors.js";
import { BaseHandler } from "./BaseHandler.js";
import type { ToolDefinition } from "../types/tools.js";

const OPEN_SQL_HINT =
  "ABAP Open SQL SELECT via ADT data preview. JOIN fields use alias~field. Sort with ASCENDING/DESCENDING. Cap rows with rowNumber (max 1000), not LIMIT. Each source line is limited to 255 characters; this tool rewrites common SQL and wraps long lines.";

export class QueryHandlers extends BaseHandler {
  /** Data preview compiles SQL with GENERATE SUBROUTINE POOL. A long stateful
   *  session keeps those pools until the 36-pool kernel limit dumps. The clone
   *  has its own cookie jar, stays stateless, and never sends sap-contextid. */
  private previewClient() {
    return this.adtclient.statelessClone;
  }

  getTools(): ToolDefinition[] {
    return [
      {
        name: "tableContents",
        description:
          "Retrieves the contents of an ABAP table. Optional sqlQuery uses the same Open SQL rules as runQuery.",
        inputSchema: {
          type: "object",
          properties: {
            ddicEntityName: {
              type: "string",
              description: "The name of the DDIC entity (table or view).",
            },
            rowNumber: {
              type: "number",
              description: "The maximum number of rows to retrieve.",
              optional: true,
            },
            decode: {
              type: "boolean",
              description: "Whether to decode the data.",
              optional: true,
            },
            sqlQuery: {
              type: "string",
              description:
                "Optional Open SQL filter or SELECT. JOIN uses alias~field. LIMIT and DESC are rewritten.",
              optional: true,
            },
          },
          required: ["ddicEntityName"],
        },
      },
      {
        name: "runQuery",
        description: OPEN_SQL_HINT,
        inputSchema: {
          type: "object",
          properties: {
            sqlQuery: {
              type: "string",
              description:
                "ABAP Open SQL SELECT. Use alias~field for JOIN, ASCENDING/DESCENDING for sort, and rowNumber instead of LIMIT.",
            },
            rowNumber: {
              type: "number",
              description:
                "The maximum number of rows to retrieve. Default 100, max 1000.",
              optional: true,
            },
            decode: {
              type: "boolean",
              description: "Whether to decode the data.",
              optional: true,
            },
          },
          required: ["sqlQuery"],
        },
      },
    ];
  }

  async handle(toolName: string, arguments_: any): Promise<any> {
    switch (toolName) {
      case "tableContents":
        return this.handleTableContents(arguments_);
      case "runQuery":
        return this.handleRunQuery(arguments_);
      default:
        throw new Error(`Tool ${toolName} not implemented in QueryHandlers`);
    }
  }

  async handleTableContents(args: any): Promise<any> {
    const startTime = performance.now();
    const originalSql =
      typeof args.sqlQuery === "string" ? args.sqlQuery : undefined;
    let executedSql = originalSql;
    let rowNumber = args.rowNumber ?? 100;
    let rewrites: string[] = [];
    try {
      if (originalSql?.trim()) {
        const prepared = prepareDataPreviewSql(originalSql, rowNumber);
        executedSql = prepared.sql;
        rowNumber = prepared.rowNumber;
        rewrites = prepared.rewrites;
      }
      const result = await this.previewClient().tableContents(
        args.ddicEntityName,
        rowNumber,
        args.decode,
        executedSql,
      );
      this.trackRequest(startTime, true);
      return this.queryResult(
        result,
        rowNumber,
        originalSql,
        executedSql,
        rewrites,
      );
    } catch (error: any) {
      this.trackRequest(startTime, false);
      throw this.queryError(error, originalSql, executedSql);
    }
  }

  async handleRunQuery(args: any): Promise<any> {
    const startTime = performance.now();
    const originalSql = args.sqlQuery;
    let executedSql = originalSql;
    let rowNumber = args.rowNumber ?? 100;
    let rewrites: string[] = [];
    try {
      const prepared = prepareDataPreviewSql(originalSql, rowNumber);
      executedSql = prepared.sql;
      rowNumber = prepared.rowNumber;
      rewrites = prepared.rewrites;
      const result = await this.previewClient().runQuery(
        executedSql,
        rowNumber,
        args.decode,
      );
      this.trackRequest(startTime, true);
      return this.queryResult(
        result,
        rowNumber,
        originalSql,
        executedSql,
        rewrites,
      );
    } catch (error: any) {
      this.trackRequest(startTime, false);
      throw this.queryError(error, originalSql, executedSql);
    }
  }

  private queryResult(
    result: unknown,
    rowNumber: number,
    originalSql: string | undefined,
    executedSql: string | undefined,
    rewrites: string[],
  ) {
    const changed =
      !!originalSql &&
      !!executedSql &&
      (originalSql.replace(/\r\n/g, "\n").trim() !== executedSql ||
        rewrites.length > 0);
    return {
      content: [
        {
          type: "text",
          text: stringify({
            status: "success",
            result,
            rowNumber,
            ...(changed ? { executedSql, rewrites } : {}),
          }),
        },
      ],
    };
  }

  private queryError(
    error: unknown,
    originalSql: string | undefined,
    executedSql: string | undefined,
  ) {
    if (error instanceof McpError) return error;
    const message = explainDataPreviewFailure(
      safeError(error),
      originalSql ?? "",
      executedSql ?? originalSql ?? "",
    );
    return new McpError(ErrorCode.InternalError, message);
  }
}
