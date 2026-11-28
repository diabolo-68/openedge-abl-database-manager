/*------------------------------------------------------------------------
  dd/query.p — data queries with server side cursors.

  open   { db, table, where, sort:[{field,desc}], useIndex, batchSize, formats:{field:fmt} }
         -> { queryId, query, columns:[...], rows:[...], done, ms }
  next   { queryId, batchSize } -> { rows, done, ms }
  close  { queryId }
  count  { db, table, where, useIndex } -> { count, ms }
  getRecord { db, table, rowid } -> { rowid, recid, values:{ field: value | [extent values] } }
  getRecords { db, table, rowids:[] } -> { records:[{ rowid, recid, values }], missing:[rowid] }

  Rows are { r: rowid, i: recid, v: [raw values], d: [display values] } with one
  column per field (extent fields: one column per element).
------------------------------------------------------------------------*/
block-level on error undo, throw.

{dd/json.i}
{dd/record.i}

define variable giNextId   as integer no-undo.
define variable giMaxOpen  as integer no-undo initial 25.

define temp-table ttQuery no-undo
  field iId      as integer
  field hQuery   as handle
  field hBuffer  as handle
  field cColumns as character   /* field[:extent] list */
  field iUsed    as int64
  index ix is primary unique iId
  index used iUsed.

/* ---------------------------------------------------------------------- */
function checkDb returns character (pcDb as character):
  if pcDb = "" or pcDb = ? or not connected(pcDb) then
    undo, throw new Progress.Lang.AppError(substitute("Database '&1' is not connected", pcDb), 0).
  return ldbname(pcDb).
end function.

/* Builds the FOR EACH phrase */
function buildQuery returns character (pcDb as character, pcTable as character, poParams as JsonObject):
  define variable cQuery as character no-undo.
  define variable cWhere as character no-undo.
  define variable cIdx   as character no-undo.
  define variable oSort  as JsonArray  no-undo.
  define variable oItem  as JsonObject no-undo.
  define variable i      as integer    no-undo.

  cWhere = trim(pChar(poParams, "where", "")).
  if cWhere begins "where " then cWhere = trim(substring(cWhere, 7)).
  cIdx = trim(pChar(poParams, "useIndex", "")).

  cQuery = substitute("for each &1.&2 no-lock", pcDb, pcTable).
  if cWhere > "" then cQuery = cQuery + " where " + cWhere.
  if cIdx > "" then cQuery = cQuery + " use-index " + cIdx.
  if poParams:Has("sort") and poParams:GetType("sort") = 5 then do:
    oSort = poParams:GetJsonArray("sort").
    do i = 1 to oSort:Length:
      oItem = oSort:GetJsonObject(i).
      cQuery = cQuery + " by " + pcTable + "." + oItem:GetCharacter("field") + (if pLog(oItem, "desc", false) then " descending" else "").
    end.
  end.
  if trim(pChar(poParams, "by", "")) > "" then cQuery = cQuery + " by " + trim(pChar(poParams, "by", "")).
  return cQuery.
end function.

/* Lets the hooks procedure rewrite the query (CustomQuery hook, phase 8) */
function applyQueryHooks returns character (pcDb as character, pcTable as character, pcQuery as character):
  define variable cQuery as character no-undo.
  cQuery = pcQuery.
  /* dd/hooks.p subscribes to these when a hooks procedure is configured */
  publish "ddCustomQuery" (pcDb, pcTable, input-output cQuery).
  publish "ddQueryOpen" (pcDb, pcTable, cQuery).
  return cQuery.
end function.

/* CustomFormat hook: the hooks procedure may change the display format of any field */
procedure applyFormatHooks:
  define input parameter pcDb     as character no-undo.
  define input parameter pcTable  as character no-undo.
  define input parameter phBuffer as handle    no-undo.

  define variable hField as handle    no-undo.
  define variable cFmt   as character no-undo.
  define variable i      as integer   no-undo.
  do i = 1 to phBuffer:num-fields:
    hField = phBuffer:buffer-field(i).
    if hField:private-data = "fmt" then next. /* explicit user format wins */
    cFmt = hField:format.
    publish "ddCustomFormat" (pcDb, pcTable, hField:name, input-output cFmt).
    if cFmt <> hField:format then do:
      hField:format = cFmt no-error.
      if not error-status:error then hField:private-data = "fmt".
    end.
  end.
end procedure.

function columnList returns character (phBuffer as handle):
  define variable cList  as character no-undo.
  define variable hField as handle    no-undo.
  define variable i      as integer   no-undo.
  define variable j      as integer   no-undo.
  do i = 1 to phBuffer:num-fields:
    hField = phBuffer:buffer-field(i).
    if hField:extent > 0 then do j = 1 to hField:extent:
      cList = cList + (if cList > "" then "," else "") + hField:name + ":" + string(j).
    end.
    else cList = cList + (if cList > "" then "," else "") + hField:name.
  end.
  return cList.
end function.

function columnsJson returns JsonArray (phBuffer as handle, pcColumns as character):
  define variable oCols  as JsonArray  no-undo.
  define variable oCol   as JsonObject no-undo.
  define variable hField as handle     no-undo.
  define variable cCol   as character  no-undo.
  define variable i      as integer    no-undo.
  oCols = new JsonArray().
  do i = 1 to num-entries(pcColumns):
    cCol = entry(i, pcColumns).
    hField = phBuffer:buffer-field(entry(1, cCol, ":")).
    oCol = new JsonObject().
    oCol:Add("key", (if num-entries(cCol, ":") > 1 then substitute("&1[&2]", hField:name, entry(2, cCol, ":")) else hField:name)).
    oCol:Add("field", hField:name).
    oCol:Add("index", (if num-entries(cCol, ":") > 1 then integer(entry(2, cCol, ":")) else 0)).
    oCol:Add("type", hField:data-type).
    oCol:Add("format", hField:format).
    oCol:Add("label", hField:column-label).
    oCols:Add(oCol).
  end.
  return oCols.
end function.

function displayValue returns character (phField as handle, piExt as integer):
  define variable cValue as character no-undo.
  if phField:data-type = "blob" then return "<BLOB>".
  if phField:data-type = "clob" then return "<CLOB>".
  if phField:buffer-value(piExt) = ? then return "?".
  if phField:data-type = "character" and phField:private-data <> "fmt" then return string(phField:buffer-value(piExt)).
  cValue = phField:string-value(piExt) no-error.
  if error-status:error or cValue = ? then cValue = string(phField:buffer-value(piExt)).
  return trim(cValue).
end function.

function rowJson returns JsonObject (phBuffer as handle, pcColumns as character):
  define variable oRow  as JsonObject no-undo.
  define variable oRaw  as JsonArray  no-undo.
  define variable oDisp as JsonArray  no-undo.
  define variable hFld  as handle     no-undo.
  define variable cCol  as character  no-undo.
  define variable iExt  as integer    no-undo.
  define variable i     as integer    no-undo.

  oRow  = new JsonObject().
  oRaw  = new JsonArray().
  oDisp = new JsonArray().
  oRow:Add("r", string(phBuffer:rowid)).
  /* RECID is not available on every DataServer */
  iExt = integer(phBuffer:recid) no-error.
  oRow:Add("i", (if error-status:error or iExt = ? then 0 else iExt)).
  iExt = 0.
  do i = 1 to num-entries(pcColumns):
    cCol = entry(i, pcColumns).
    hFld = phBuffer:buffer-field(entry(1, cCol, ":")).
    iExt = (if num-entries(cCol, ":") > 1 then integer(entry(2, cCol, ":")) else 0).
    run addRaw(oRaw, hFld, iExt).
    oDisp:Add(displayValue(hFld, iExt)).
  end.
  oRow:Add("v", oRaw).
  oRow:Add("d", oDisp).
  return oRow.
end function.

/* Fetches up to piBatch rows from an open query */
function fetchRows returns JsonArray (buffer bQuery for ttQuery, piBatch as integer, output plDone as logical):
  define variable oRows as JsonArray no-undo.
  define variable n     as integer   no-undo.
  oRows = new JsonArray().
  plDone = false.
  do while n < piBatch:
    bQuery.hQuery:get-next(no-lock).
    if bQuery.hQuery:query-off-end then do:
      plDone = true.
      leave.
    end.
    oRows:Add(rowJson(bQuery.hBuffer, bQuery.cColumns)).
    n = n + 1.
  end.
  bQuery.iUsed = etime.
  return oRows.
end function.

procedure closeQuery:
  define input parameter piId as integer no-undo.
  define buffer bQuery for ttQuery.
  find bQuery where bQuery.iId = piId no-error.
  if not available bQuery then return.
  if valid-handle(bQuery.hQuery) then do:
    bQuery.hQuery:query-close() no-error.
    delete object bQuery.hQuery no-error.
  end.
  if valid-handle(bQuery.hBuffer) then delete object bQuery.hBuffer no-error.
  delete bQuery.
end procedure.

/* ---------------------------------------------------------------------- */
procedure open:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb      as character  no-undo.
  define variable cTable   as character  no-undo.
  define variable cQuery   as character  no-undo.
  define variable hQuery   as handle     no-undo.
  define variable hBuffer  as handle     no-undo.
  define variable oRes     as JsonObject no-undo.
  define variable oFmt     as JsonObject no-undo.
  define variable cNames   as character  no-undo extent.
  define variable hField   as handle     no-undo.
  define variable lDone    as logical    no-undo.
  define variable iStart   as int64      no-undo.
  define variable i        as integer    no-undo.
  define variable iOpen    as integer    no-undo.
  define buffer bQuery for ttQuery.

  iStart = etime.
  cDb    = checkDb(pChar(poParams, "db", "")).
  cTable = pChar(poParams, "table", "").

  create buffer hBuffer for table cDb + "." + cTable.
  /* Format overrides */
  if poParams:Has("formats") and poParams:GetType("formats") = 4 then do:
    oFmt = poParams:GetJsonObject("formats").
    cNames = oFmt:GetNames().
    do i = 1 to extent(cNames):
      hField = hBuffer:buffer-field(cNames[i]) no-error.
      if valid-handle(hField) then do:
        hField:format = oFmt:GetCharacter(cNames[i]) no-error.
        if not error-status:error then hField:private-data = "fmt".
      end.
    end.
  end.

  run applyFormatHooks(cDb, cTable, hBuffer).
  cQuery = applyQueryHooks(cDb, cTable, buildQuery(cDb, cTable, poParams)).
  create query hQuery.
  hQuery:set-buffers(hBuffer).
  hQuery:forward-only = true.
  do on error undo, throw:
    hQuery:query-prepare(cQuery).
    hQuery:query-open().
    catch e as Progress.Lang.Error:
      delete object hQuery no-error.
      delete object hBuffer no-error.
      undo, throw new Progress.Lang.AppError(substitute("Invalid query: &1", e:GetMessage(1)), 0).
    end catch.
  end.

  /* Limit the number of open cursors */
  for each bQuery: iOpen = iOpen + 1. end.
  if iOpen >= giMaxOpen then do:
    find first bQuery use-index used no-error.
    if available bQuery then run closeQuery(bQuery.iId).
  end.

  giNextId = giNextId + 1.
  create bQuery.
  assign
    bQuery.iId      = giNextId
    bQuery.hQuery   = hQuery
    bQuery.hBuffer  = hBuffer
    bQuery.cColumns = columnList(hBuffer)
    bQuery.iUsed    = etime.

  oRes = new JsonObject().
  oRes:Add("queryId", bQuery.iId).
  oRes:Add("query", cQuery).
  oRes:Add("columns", columnsJson(hBuffer, bQuery.cColumns)).
  oRes:Add("rows", fetchRows(buffer bQuery, pInt(poParams, "batchSize", 200), output lDone)).
  oRes:Add("done", lDone).
  oRes:Add("ms", etime - iStart).
  if lDone then run closeQuery(bQuery.iId).
  poResult = oRes.
end procedure.

procedure next:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable oRes   as JsonObject no-undo.
  define variable lDone  as logical    no-undo.
  define variable iStart as int64      no-undo.
  define buffer bQuery for ttQuery.

  iStart = etime.
  find bQuery where bQuery.iId = pInt(poParams, "queryId", 0) no-error.
  if not available bQuery then
    undo, throw new Progress.Lang.AppError("Query is closed (re-run the query)", 0).
  oRes = new JsonObject().
  oRes:Add("rows", fetchRows(buffer bQuery, pInt(poParams, "batchSize", 200), output lDone)).
  oRes:Add("done", lDone).
  oRes:Add("ms", etime - iStart).
  if lDone then run closeQuery(bQuery.iId).
  poResult = oRes.
end procedure.

procedure close:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.
  run closeQuery(pInt(poParams, "queryId", 0)).
  poResult = new JsonObject().
end procedure.

procedure openQueries:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.
  define variable oRes as JsonObject no-undo.
  define variable n    as integer    no-undo.
  for each ttQuery: n = n + 1. end.
  oRes = new JsonObject().
  oRes:Add("count", n).
  poResult = oRes.
end procedure.

procedure count:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb     as character  no-undo.
  define variable cTable  as character  no-undo.
  define variable hQuery  as handle     no-undo.
  define variable hBuffer as handle     no-undo.
  define variable iCount  as int64      no-undo.
  define variable iStart  as int64      no-undo.
  define variable oRes    as JsonObject no-undo.
  define variable oNoSort as JsonObject no-undo.

  iStart = etime.
  cDb    = checkDb(pChar(poParams, "db", "")).
  cTable = pChar(poParams, "table", "").
  oNoSort = cast(poParams:Clone(), JsonObject).
  if oNoSort:Has("sort") then oNoSort:Remove("sort").
  if oNoSort:Has("by") then oNoSort:Remove("by").
  create buffer hBuffer for table cDb + "." + cTable.
  create query hQuery.
  hQuery:set-buffers(hBuffer).
  hQuery:forward-only = true.
  hQuery:query-prepare(applyQueryHooks(cDb, cTable, buildQuery(cDb, cTable, oNoSort))).
  hQuery:query-open().
  hQuery:get-first(no-lock).
  do while not hQuery:query-off-end:
    iCount = iCount + 1.
    hQuery:get-next(no-lock).
  end.
  oRes = new JsonObject().
  oRes:Add("count", iCount).
  oRes:Add("ms", etime - iStart).
  poResult = oRes.
  finally:
    if valid-handle(hQuery) then delete object hQuery.
    if valid-handle(hBuffer) then delete object hBuffer.
  end finally.
end procedure.

/* One record with all its fields, raw values (extents as arrays) */
procedure getRecord:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb     as character  no-undo.
  define variable hBuffer as handle     no-undo.
  define variable oRes    as JsonObject no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  create buffer hBuffer for table cDb + "." + pChar(poParams, "table", "").
  hBuffer:find-by-rowid(to-rowid(pChar(poParams, "rowid", "")), no-lock) no-error.
  if not hBuffer:available then
    undo, throw new Progress.Lang.AppError("Record not found (deleted by another user?)", 0).
  oRes = new JsonObject().
  oRes:Add("rowid", string(hBuffer:rowid)).
  oRes:Add("recid", integer(hBuffer:recid)).
  oRes:Add("values", recordValues(hBuffer)).
  poResult = oRes.
  finally:
    if valid-handle(hBuffer) then delete object hBuffer.
  end finally.
end procedure.

/* Full records for a list of rowids (editor, backups): { records:[{ rowid, recid, values }], missing:[rowid] } */
procedure getRecords:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb      as character  no-undo.
  define variable hBuffer  as handle     no-undo.
  define variable oRowids  as JsonArray  no-undo.
  define variable oList    as JsonArray  no-undo.
  define variable oMissing as JsonArray  no-undo.
  define variable oRec     as JsonObject no-undo.
  define variable oRes     as JsonObject no-undo.
  define variable i        as integer    no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  create buffer hBuffer for table cDb + "." + pChar(poParams, "table", "").
  oRowids = (if poParams:Has("rowids") then poParams:GetJsonArray("rowids") else new JsonArray()).
  oList = new JsonArray().
  oMissing = new JsonArray().
  do i = 1 to oRowids:Length:
    hBuffer:find-by-rowid(to-rowid(oRowids:GetCharacter(i)), no-lock) no-error.
    if not hBuffer:available then do:
      oMissing:Add(oRowids:GetCharacter(i)).
      next.
    end.
    oRec = new JsonObject().
    oRec:Add("rowid", string(hBuffer:rowid)).
    oRec:Add("recid", integer(hBuffer:recid)).
    oRec:Add("values", recordValues(hBuffer)).
    oList:Add(oRec).
  end.
  oRes = new JsonObject().
  oRes:Add("records", oList).
  oRes:Add("missing", oMissing).
  poResult = oRes.
  finally:
    if valid-handle(hBuffer) then delete object hBuffer.
  end finally.
end procedure.

/* Grid rows for a list of rowids (refresh after edits): { rows:[...], missing:[rowid] } */
procedure getRows:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb      as character  no-undo.
  define variable hBuffer  as handle     no-undo.
  define variable hField   as handle     no-undo.
  define variable oRowids  as JsonArray  no-undo.
  define variable oRows    as JsonArray  no-undo.
  define variable oMissing as JsonArray  no-undo.
  define variable oFmt     as JsonObject no-undo.
  define variable oRes     as JsonObject no-undo.
  define variable cNames   as character  no-undo extent.
  define variable cColumns as character  no-undo.
  define variable i        as integer    no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  create buffer hBuffer for table cDb + "." + pChar(poParams, "table", "").
  if poParams:Has("formats") and poParams:GetType("formats") = 4 then do:
    oFmt = poParams:GetJsonObject("formats").
    cNames = oFmt:GetNames().
    do i = 1 to extent(cNames):
      hField = hBuffer:buffer-field(cNames[i]) no-error.
      if valid-handle(hField) then do:
        hField:format = oFmt:GetCharacter(cNames[i]) no-error.
        if not error-status:error then hField:private-data = "fmt".
      end.
    end.
  end.
  cColumns = columnList(hBuffer).
  oRows = new JsonArray().
  oMissing = new JsonArray().
  oRowids = poParams:GetJsonArray("rowids").
  do i = 1 to oRowids:Length:
    hBuffer:find-by-rowid(to-rowid(oRowids:GetCharacter(i)), no-lock) no-error.
    if hBuffer:available then oRows:Add(rowJson(hBuffer, cColumns)).
    else oMissing:Add(oRowids:GetCharacter(i)).
  end.
  oRes = new JsonObject().
  oRes:Add("rows", oRows).
  oRes:Add("missing", oMissing).
  poResult = oRes.
  finally:
    if valid-handle(hBuffer) then delete object hBuffer.
  end finally.
end procedure.

/* LOB content, loaded on demand: { db, table, rowid, field, maxChars } -> { type, size, text?, truncated } */
procedure getLob:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb     as character  no-undo.
  define variable hBuffer as handle     no-undo.
  define variable hField  as handle     no-undo.
  define variable lcText  as longchar   no-undo.
  define variable mData   as memptr     no-undo.
  define variable iMax    as int64      no-undo.
  define variable iSize   as int64      no-undo.
  define variable oRes    as JsonObject no-undo.
  define variable cHex    as character  no-undo.
  define variable i       as integer    no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  iMax = pInt(poParams, "maxChars", 1000000).
  create buffer hBuffer for table cDb + "." + pChar(poParams, "table", "").
  hBuffer:find-by-rowid(to-rowid(pChar(poParams, "rowid", "")), no-lock) no-error.
  if not hBuffer:available then undo, throw new Progress.Lang.AppError("Record not found", 0).
  hField = hBuffer:buffer-field(pChar(poParams, "field", "")).
  oRes = new JsonObject().
  oRes:Add("type", hField:data-type).
  if hField:buffer-value = ? then do:
    oRes:AddNull("text").
    oRes:Add("size", 0).
    oRes:Add("truncated", false).
  end.
  else if hField:data-type = "clob" then do:
    copy-lob from hField:buffer-value to lcText.
    iSize = length(lcText).
    oRes:Add("size", iSize).
    oRes:Add("truncated", iSize > iMax).
    if iSize > iMax then lcText = substring(lcText, 1, iMax).
    oRes:Add("text", lcText).
  end.
  else do:
    copy-lob from hField:buffer-value to mData.
    iSize = get-size(mData).
    oRes:Add("size", iSize).
    oRes:Add("truncated", iSize > 4096).
    do i = 1 to min(iSize, 4096):
      cHex = cHex + string(hex-encode(get-bytes(mData, i, 1))).
    end.
    oRes:Add("hex", cHex).
  end.
  poResult = oRes.
  finally:
    set-size(mData) = 0.
    if valid-handle(hBuffer) then delete object hBuffer.
  end finally.
end procedure.

/* Writes a LOB to a file: { db, table, rowid, field, file } -> { file, size } */
procedure saveLob:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb     as character  no-undo.
  define variable hBuffer as handle     no-undo.
  define variable hField  as handle     no-undo.
  define variable cFile   as character  no-undo.
  define variable oRes    as JsonObject no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  cFile = pChar(poParams, "file", "").
  create buffer hBuffer for table cDb + "." + pChar(poParams, "table", "").
  hBuffer:find-by-rowid(to-rowid(pChar(poParams, "rowid", "")), no-lock) no-error.
  if not hBuffer:available then undo, throw new Progress.Lang.AppError("Record not found", 0).
  hField = hBuffer:buffer-field(pChar(poParams, "field", "")).
  if hField:buffer-value = ? then undo, throw new Progress.Lang.AppError(substitute("&1 is unknown (?)", hField:name), 0).
  copy-lob from hField:buffer-value to file cFile no-convert.
  file-info:file-name = cFile.
  oRes = new JsonObject().
  oRes:Add("file", cFile).
  oRes:Add("size", file-info:file-size).
  poResult = oRes.
  finally:
    if valid-handle(hBuffer) then delete object hBuffer.
  end finally.
end procedure.
