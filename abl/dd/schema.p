/*------------------------------------------------------------------------
  dd/schema.p — database metaschema: tables, fields, indexes, signature.
  Everything is dynamic (no static DB references) so it compiles without
  any connected database and works for any logical database name.
------------------------------------------------------------------------*/
block-level on error undo, throw.

{dd/json.i}

function checkDb returns character (pcDb as character):
  if pcDb = "" or pcDb = ? or not connected(pcDb) then
    undo, throw new Progress.Lang.AppError(substitute("Database '&1' is not connected", pcDb), 0).
  return ldbname(pcDb).
end function.

/* Runs a dynamic FOR EACH on a metaschema table, returns the query handle (buffers via GET-BUFFER-HANDLE) */
function openMeta returns handle (pcDb as character, pcTables as character, pcWhere as character):
  define variable hQuery as handle no-undo.
  define variable hBuf   as handle no-undo.
  define variable i      as integer no-undo.
  create query hQuery.
  do i = 1 to num-entries(pcTables):
    create buffer hBuf for table pcDb + "." + entry(i, pcTables).
    hQuery:add-buffer(hBuf).
  end.
  hQuery:query-prepare(pcWhere).
  hQuery:query-open().
  return hQuery.
end function.

procedure closeMeta:
  define input parameter phQuery as handle no-undo.
  define variable i     as integer no-undo.
  define variable hBufs as handle  no-undo extent 18.
  define variable iNum  as integer no-undo.
  if not valid-handle(phQuery) then return.
  iNum = phQuery:num-buffers.
  do i = 1 to iNum:
    hBufs[i] = phQuery:get-buffer-handle(i).
  end.
  delete object phQuery.
  do i = 1 to iNum:
    if valid-handle(hBufs[i]) then delete object hBufs[i].
  end.
end procedure.

function fv returns character (phBuf as handle, pcField as character):
  define variable h as handle no-undo.
  h = phBuf:buffer-field(pcField) no-error.
  if not valid-handle(h) then return ?.
  return string(h:buffer-value).
end function.

function fieldValue returns handle (phBuf as handle, pcField as character):
  return phBuf:buffer-field(pcField).
end function.

/* Finds the _File record of a table, throws if missing */
function findTable returns handle (pcDb as character, pcTable as character):
  define variable hFile as handle no-undo.
  create buffer hFile for table pcDb + "._File".
  hFile:find-first(substitute("where _File._File-Name = &1 and (_File._Owner = 'PUB' or _File._File-Number < 0 or _File._Owner = 'SYSPROGRESS')", quoter(pcTable)), no-lock) no-error.
  if not hFile:available then do:
    delete object hFile.
    undo, throw new Progress.Lang.AppError(substitute("Table '&1' not found in database '&2'", pcTable, pcDb), 0).
  end.
  return hFile.
end function.

/* ---------------------------------------------------------------------- */
procedure getTables:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb     as character no-undo.
  define variable lSystem as logical   no-undo.
  define variable hQuery  as handle    no-undo.
  define variable hFile   as handle    no-undo.
  define variable oList   as JsonArray no-undo.
  define variable oTable  as JsonObject no-undo.
  define variable iNum    as integer   no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  lSystem = pLog(poParams, "includeSystem", false).
  oList = new JsonArray().
  hQuery = openMeta(cDb, "_File",
    "for each _File no-lock where " +
    (if lSystem then "(_File._Owner = 'PUB' or _File._File-Number < 0 or _File._Owner = 'SYSPROGRESS')" else "_File._Owner = 'PUB' and _File._File-Number > 0 and _File._File-Number < 32768") +
    " by _File._File-Name").
  hFile = hQuery:get-buffer-handle(1).
  hQuery:get-first().
  do while not hQuery:query-off-end:
    iNum = hFile::_File-Number.
    oTable = new JsonObject().
    oTable:Add("name", hFile::_File-Name).
    oTable:Add("label", hFile::_File-Label).
    oTable:Add("description", hFile::_Desc).
    oTable:Add("dumpName", hFile::_Dump-Name).
    oTable:Add("hidden", hFile::_Hidden).
    oTable:Add("frozen", hFile::_Frozen).
    oTable:Add("number", iNum).
    oTable:Add("owner", hFile::_Owner).
    oTable:Add("system", iNum < 0 or iNum >= 32768).
    oTable:Add("vst", iNum <= -16385).
    oTable:Add("lastChange", hFile::_Last-Change).
    oList:Add(oTable).
    hQuery:get-next().
  end.
  poResult = oList.
  finally:
    run closeMeta(hQuery).
  end finally.
end procedure.

/* ---------------------------------------------------------------------- */
function fieldJson returns JsonObject (phField as handle):
  define variable oField as JsonObject no-undo.
  oField = new JsonObject().
  oField:Add("name", phField::_Field-Name).
  oField:Add("type", phField::_Data-Type).
  oField:Add("format", phField::_Format).
  oField:Add("label", phField::_Label).
  oField:Add("columnLabel", phField::_Col-label).
  oField:Add("extent", phField::_Extent).
  oField:Add("mandatory", phField::_Mandatory).
  oField:Add("initial", phField::_Initial).
  oField:Add("order", phField::_Order).
  oField:Add("decimals", phField::_Decimals).
  oField:Add("description", phField::_Desc).
  oField:Add("help", phField::_Help).
  oField:Add("caseSensitive", phField::_Fld-case).
  oField:Add("sqlWidth", phField::_Width).
  return oField.
end function.

procedure getFields:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb    as character no-undo.
  define variable hFile  as handle    no-undo.
  define variable hQuery as handle    no-undo.
  define variable hField as handle    no-undo.
  define variable oList  as JsonArray no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  hFile = findTable(cDb, pChar(poParams, "table", "")).
  oList = new JsonArray().
  hQuery = openMeta(cDb, "_Field", substitute("for each _Field no-lock where _Field._File-recid = &1 by _Field._Order", hFile:recid)).
  hField = hQuery:get-buffer-handle(1).
  hQuery:get-first().
  do while not hQuery:query-off-end:
    oList:Add(fieldJson(hField)).
    hQuery:get-next().
  end.
  poResult = oList.
  finally:
    run closeMeta(hQuery).
    if valid-handle(hFile) then delete object hFile.
  end finally.
end procedure.

/* Field names of every user table: { "table": ["f1","f2"] } — used for "tables containing field" filters */
procedure getAllFieldNames:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb    as character  no-undo.
  define variable hQuery as handle     no-undo.
  define variable hFile  as handle     no-undo.
  define variable hField as handle     no-undo.
  define variable oRes   as JsonObject no-undo.
  define variable oList  as JsonArray  no-undo.
  define variable cTable as character  no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  oRes = new JsonObject().
  hQuery = openMeta(cDb, "_File,_Field",
    "for each _File no-lock where _File._Owner = 'PUB' and _File._File-Number > 0 and _File._File-Number < 32768, " +
    "each _Field no-lock where _Field._File-recid = recid(_File)").
  hFile  = hQuery:get-buffer-handle(1).
  hField = hQuery:get-buffer-handle(2).
  hQuery:get-first().
  do while not hQuery:query-off-end:
    if hFile::_File-Name <> cTable then do:
      cTable = hFile::_File-Name.
      oList = new JsonArray().
      oRes:Add(cTable, oList).
    end.
    oList:Add(hField::_Field-Name).
    hQuery:get-next().
  end.
  poResult = oRes.
  finally:
    run closeMeta(hQuery).
  end finally.
end procedure.

/* ---------------------------------------------------------------------- */
procedure getIndexes:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb     as character  no-undo.
  define variable hFile   as handle     no-undo.
  define variable hQuery  as handle     no-undo.
  define variable hIndex  as handle     no-undo.
  define variable hQry2   as handle     no-undo.
  define variable hIdxFld as handle     no-undo.
  define variable hField  as handle     no-undo.
  define variable oList   as JsonArray  no-undo.
  define variable oIndex  as JsonObject no-undo.
  define variable oFields as JsonArray  no-undo.
  define variable oFld    as JsonObject no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  hFile = findTable(cDb, pChar(poParams, "table", "")).
  oList = new JsonArray().
  hQuery = openMeta(cDb, "_Index", substitute("for each _Index no-lock where _Index._File-recid = &1 by _Index._Index-Name", hFile:recid)).
  hIndex = hQuery:get-buffer-handle(1).
  hQuery:get-first().
  do while not hQuery:query-off-end:
    oIndex = new JsonObject().
    oIndex:Add("name", hIndex::_Index-Name).
    oIndex:Add("primary", hFile::_Prime-Index = hIndex:recid).
    oIndex:Add("unique", hIndex::_Unique).
    oIndex:Add("active", hIndex::_Active).
    oIndex:Add("word", hIndex::_WordIdx <> ? and hIndex::_WordIdx > 0).
    oIndex:Add("description", hIndex::_Desc).
    oFields = new JsonArray().
    hQry2 = openMeta(cDb, "_Index-Field,_Field",
      substitute("for each _Index-Field no-lock where _Index-Field._Index-recid = &1, first _Field no-lock where recid(_Field) = _Index-Field._Field-recid by _Index-Field._Index-Seq", hIndex:recid)).
    hIdxFld = hQry2:get-buffer-handle(1).
    hField  = hQry2:get-buffer-handle(2).
    hQry2:get-first().
    do while not hQry2:query-off-end:
      oFld = new JsonObject().
      oFld:Add("name", hField::_Field-Name).
      oFld:Add("descending", not hIdxFld::_Ascending).
      oFld:Add("abbreviate", hIdxFld::_Abbreviate).
      oFields:Add(oFld).
      hQry2:get-next().
    end.
    run closeMeta(hQry2).
    oIndex:Add("fields", oFields).
    oList:Add(oIndex).
    hQuery:get-next().
  end.
  poResult = oList.
  finally:
    run closeMeta(hQuery).
    if valid-handle(hFile) then delete object hFile.
  end finally.
end procedure.

/* Cheap signature of the user schema, to invalidate caches */
procedure getSignature:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb    as character  no-undo.
  define variable hQuery as handle     no-undo.
  define variable hFile  as handle     no-undo.
  define variable iCount as integer    no-undo.
  define variable iCrc   as int64      no-undo.
  define variable iLast  as int64      no-undo.
  define variable oRes   as JsonObject no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  hQuery = openMeta(cDb, "_File", "for each _File no-lock where _File._Owner = 'PUB' and _File._File-Number > 0 and _File._File-Number < 32768").
  hFile = hQuery:get-buffer-handle(1).
  hQuery:get-first().
  do while not hQuery:query-off-end:
    iCount = iCount + 1.
    iCrc = iCrc + (if hFile::_CRC = ? then 0 else hFile::_CRC).
    if hFile::_Last-Change <> ? and hFile::_Last-Change > iLast then iLast = hFile::_Last-Change.
    hQuery:get-next().
  end.
  oRes = new JsonObject().
  oRes:Add("signature", substitute("&1-&2-&3", iCount, iCrc, iLast)).
  poResult = oRes.
  finally:
    run closeMeta(hQuery).
  end finally.
end procedure.

/* ---------------------------------------------------------------------- */
/* Sequences: { db } -> [{ name, initial, increment, min, max, cycle, current }] */
procedure getSequences:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb    as character  no-undo.
  define variable hQuery as handle     no-undo.
  define variable hSeq   as handle     no-undo.
  define variable oList  as JsonArray  no-undo.
  define variable oSeq   as JsonObject no-undo.
  define variable iCur   as int64      no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  oList = new JsonArray().
  hQuery = openMeta(cDb, "_Sequence", "for each _Sequence no-lock by _Sequence._Seq-Name").
  hSeq = hQuery:get-buffer-handle(1).
  hQuery:get-first().
  do while not hQuery:query-off-end:
    oSeq = new JsonObject().
    oSeq:Add("name", hSeq::_Seq-Name).
    oSeq:Add("initial", hSeq::_Seq-Init).
    oSeq:Add("increment", hSeq::_Seq-Incr).
    oSeq:Add("min", hSeq::_Seq-Min).
    if hSeq::_Seq-Max = ? then oSeq:AddNull("max"). else oSeq:Add("max", hSeq::_Seq-Max).
    oSeq:Add("cycle", hSeq::_Cycle-Ok).
    iCur = dynamic-current-value(hSeq::_Seq-Name, cDb) no-error.
    if error-status:error then oSeq:AddNull("current"). else oSeq:Add("current", iCur).
    oList:Add(oSeq).
    hQuery:get-next().
  end.
  poResult = oList.
  finally:
    run closeMeta(hQuery).
  end finally.
end procedure.

/* { db, name, value } -> { name, current } */
procedure setSequence:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb   as character  no-undo.
  define variable cName as character  no-undo.
  define variable oRes  as JsonObject no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  if dbrestrictions(cDb) matches "*READ-ONLY*" then
    undo, throw new Progress.Lang.AppError(substitute("Database '&1' is connected read-only", cDb), 0).
  cName = pChar(poParams, "name", "").
  dynamic-current-value(cName, cDb) = poParams:GetInt64("value").
  oRes = new JsonObject().
  oRes:Add("name", cName).
  oRes:Add("current", dynamic-current-value(cName, cDb)).
  poResult = oRes.
end procedure.
