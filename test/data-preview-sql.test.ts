import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DATA_PREVIEW_LINE_LIMIT,
  explainDataPreviewFailure,
  prepareDataPreviewSql,
  wrapDataPreviewSql,
} from "../src/lib/dataPreviewSql.js";

test("JOIN dots become tildes and string literals stay unchanged", () => {
  const prepared = prepareDataPreviewSql(
    "SELECT e071.trkorr, e070.trstatus FROM e071 INNER JOIN e070 ON e070.trkorr = e071.trkorr WHERE e070.as4text = 'a.b'",
  );
  assert.equal(
    prepared.sql,
    "SELECT e071~trkorr, e070~trstatus FROM e071 INNER JOIN e070 ON e070~trkorr = e071~trkorr WHERE e070~as4text = 'a.b'",
  );
  assert.ok(prepared.rewrites.includes("rewrote alias.field to alias~field"));
});

test("namespaced tables keep slash names when rewriting dots", () => {
  const prepared = prepareDataPreviewSql(
    "SELECT /scwm/ordim_c.tanum FROM /scwm/ordim_c INNER JOIN /scdl/db_refdoc ON /scwm/ordim_c.rdocid = /scdl/db_refdoc.docid",
  );
  assert.match(prepared.sql, /\/scwm\/ordim_c~tanum/);
  assert.match(prepared.sql, /\/scdl\/db_refdoc~docid/);
});

test("LIMIT, DESC, semicolon, SELECT SINGLE and UP TO map to data preview rules", () => {
  const limited = prepareDataPreviewSql(
    "SELECT mandt FROM t000 ORDER BY mandt DESC LIMIT 5;",
    100,
  );
  assert.equal(limited.sql, "SELECT mandt FROM t000 ORDER BY mandt DESCENDING");
  assert.equal(limited.rowNumber, 5);

  const single = prepareDataPreviewSql("SELECT SINGLE mandt FROM t000", 50);
  assert.equal(single.sql, "SELECT mandt FROM t000");
  assert.equal(single.rowNumber, 1);

  const upTo = prepareDataPreviewSql(
    "SELECT mandt FROM t000 UP TO 3 ROWS",
    100,
  );
  assert.equal(upTo.sql, "SELECT mandt FROM t000");
  assert.equal(upTo.rowNumber, 3);
});

test("OFFSET is rejected and comments are stripped", () => {
  assert.throws(
    () => prepareDataPreviewSql("SELECT mandt FROM t000 LIMIT 5 OFFSET 10"),
    /OFFSET/,
  );
  const prepared = prepareDataPreviewSql(
    "-- header\nSELECT mandt FROM t000 /* keep going */ WHERE mandt = '100'",
  );
  assert.equal(prepared.sql, "SELECT mandt FROM t000 WHERE mandt = '100'");
});

test("lines longer than 255 characters wrap on whitespace", () => {
  const sql =
    "SELECT monat, data_source, fl, create_user, create_date, COUNT( * ) AS cnt, SUM( pjje_bs ) AS sum_bs FROM zfit0034c WHERE bukrs = '1100' AND gjahr = '2026' AND monat IN ( '11', '12' ) GROUP BY monat, data_source, fl, create_user, create_date ORDER BY monat, data_source, fl";
  assert.ok(sql.length > DATA_PREVIEW_LINE_LIMIT);
  const prepared = prepareDataPreviewSql(sql);
  for (const line of prepared.sql.split("\n"))
    assert.ok(line.length <= DATA_PREVIEW_LINE_LIMIT, line);
  assert.equal(prepared.sql.replace(/\n/g, " ").replace(/ +/g, " "), sql);
  assert.ok(prepared.rewrites.includes("wrapped lines to 255 characters"));
});

test("wrapping does not split a string literal", () => {
  const literal = "X".repeat(40);
  const sql = `SELECT mandt FROM t000 WHERE mtext = '${literal}' AND ort01 = 'SZ' AND mwaer = 'CNY' AND adrnr = '1' AND cccategory = 'C' AND logsys = 'BKDCLNT100' AND changeuser = 'SAPCO'`;
  const wrapped = wrapDataPreviewSql(sql, 80);
  assert.match(wrapped, new RegExp(`'${literal}'`));
  for (const line of wrapped.split("\n")) assert.ok(line.length <= 80);
});

test("a single token longer than 255 characters is rejected", () => {
  const sql = `SELECT mandt FROM t000 WHERE mtext = '${"X".repeat(260)}'`;
  assert.throws(() => prepareDataPreviewSql(sql), /cannot be wrapped/);
});

test("parse failures get an Open SQL hint", () => {
  const message = explainDataPreviewFailure(
    "仅允许一个 SELECT 语句。",
    "SELECT a.x FROM t AS a",
    "SELECT a~x FROM t AS a",
  );
  assert.match(message, /alias~field/);
  assert.match(message, /rewritten/);
});
