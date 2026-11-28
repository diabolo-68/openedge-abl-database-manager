/*------------------------------------------------------------------------
  dd/dump.p — .d dump / load (EXPORT / IMPORT format), .df dump, bulk save.

  dumpData { db, table, where, useIndex, by, rowids?, file }   -> { records, file, ms }
  loadData { db, table, file, disableTriggers, dryRun, stopAfterErrors }
           -> { loaded, errors:[{line, message}], dryRun, ms }
  dumpDf   { db, tables: "ALL" | "t1,t2", file }               -> { file }
  saveMany { db, table, records:[{values}], disableTriggers, dryRun }
           -> { created, errors:[{index, message}], rowids:[...] }

  EXPORT / IMPORT need static buffers: a tiny program is generated in the
  session temp directory and compiled on the fly.
------------------------------------------------------------------------*/
block-level on error undo, throw.

{dd/json.i}
{dd/record.i}

function checkDb returns character (pcDb as character):
  if pcDb = "" or pcDb = ? or not connected(pcDb) then
    undo, throw new Progress.Lang.AppError(substitute("Database '&1' is not connected", pcDb), 0).
  return ldbname(pcDb).
end function.

function checkWritable returns logical (pcDb as character, pcTable as character):
  if dbrestrictions(pcDb) matches "*READ-ONLY*" then
    undo, throw new Progress.Lang.AppError(substitute("Database '&1' is connected read-only", pcDb), 0).
  if pcTable begins "_" then
    undo, throw new Progress.Lang.AppError("System tables (metaschema / VST) cannot be loaded", 0).
  return true.
end function.

/* Validates a table name (no code injection in generated programs) */
function checkTableName returns character (pcDb as character, pcTable as character):
  define variable hBuf as handle  no-undo.
  define variable i    as integer no-undo.
  if pcTable = "" or pcTable = ? then
    undo, throw new Progress.Lang.AppError("No table name", 0).
  do i = 1 to length(pcTable):
    if index(" .:;,()'~"~~~{~}[]/~\*=<>", substring(pcTable, i, 1)) > 0 then
      undo, throw new Progress.Lang.AppError(substitute("Invalid table name '&1'", pcTable), 0).
  end.
  create buffer hBuf for table pcDb + "." + pcTable.
  delete object hBuf.
  return pcTable.
end function.

function tempProgram returns character (pcPrefix as character):
  return replace(session:temp-directory, "~\", "/") + "/" + pcPrefix + guid(generate-uuid) + ".p".
end function.

procedure writeProgram:
  define input parameter pcFile as character no-undo.
  define input parameter pcCode as longchar  no-undo.
  copy-lob from pcCode to file pcFile no-convert.
end procedure.

/* ---------------------------------------------------------------------- */
procedure dumpData:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb     as character  no-undo.
  define variable cTable  as character  no-undo.
  define variable cWhere  as character  no-undo.
  define variable cProg   as character  no-undo.
  define variable cRowids as character  no-undo.
  define variable lcCode  as longchar   no-undo.
  define variable iCount  as int64      no-undo.
  define variable iStart  as int64      no-undo.
  define variable oRowids as JsonArray  no-undo.
  define variable oRes    as JsonObject no-undo.
  define variable i       as integer    no-undo.
  define variable cOrder  as character  no-undo.

  iStart = etime.
  cDb    = checkDb(pChar(poParams, "db", "")).
  cTable = checkTableName(cDb, pChar(poParams, "table", "")).
  cWhere = trim(pChar(poParams, "where", "")).
  if pChar(poParams, "useIndex", "") > "" then cOrder = " use-index " + pChar(poParams, "useIndex", "").
  if pChar(poParams, "by", "") > "" then cOrder = cOrder + " by " + pChar(poParams, "by", "").

  if poParams:Has("rowids") and poParams:GetType("rowids") = 5 then do:
    oRowids = poParams:GetJsonArray("rowids").
    do i = 1 to oRowids:Length:
      cRowids = cRowids + (if i > 1 then "," else "") + oRowids:GetCharacter(i).
    end.
  end.

  /* Validate the WHERE phrase with a dynamic query before generating code */
  if cWhere > "" or cOrder > "" then do:
    define variable hQ as handle no-undo.
    define variable hB as handle no-undo.
    create buffer hB for table cDb + "." + cTable.
    create query hQ.
    hQ:set-buffers(hB).
    do on error undo, throw:
      hQ:query-prepare(substitute("for each &1.&2 no-lock &3 &4", cDb, cTable, (if cWhere > "" then "where " + cWhere else ""), cOrder)).
      catch e as Progress.Lang.Error:
        undo, throw new Progress.Lang.AppError("Invalid query: " + e:GetMessage(1), 0).
      end catch.
      finally:
        delete object hQ no-error.
        delete object hB no-error.
      end finally.
    end.
  end.

  lcCode =
    "define input  parameter pcFile   as character no-undo.~n" +
    "define input  parameter pcRowids as character no-undo.~n" +
    "define output parameter piCount  as int64     no-undo.~n" +
    "define variable i as integer no-undo.~n" +
    "output to value(pcFile).~n" +
    "if pcRowids > '' then do i = 1 to num-entries(pcRowids):~n" +
    "  find &T where rowid(&T) = to-rowid(entry(i, pcRowids)) no-lock no-error.~n" +
    "  if available &T then do: export &T. piCount = piCount + 1. end.~n" +
    "end.~n" +
    "else for each &T no-lock " + (if cWhere > "" then "where " + cWhere else "") + cOrder + ":~n" +
    "  export &T.~n" +
    "  piCount = piCount + 1.~n" +
    "end.~n" +
    "output close.~n".
  lcCode = replace(lcCode, "&T", cDb + "." + cTable).

  cProg = tempProgram("dddump").
  run writeProgram(cProg, lcCode).
  do on error undo, throw:
    run value(cProg) (pChar(poParams, "file", ""), cRowids, output iCount).
    finally:
      os-delete value(cProg).
    end finally.
  end.
  publish "ddCustomDump" (cDb, cTable, pChar(poParams, "file", "")).

  oRes = new JsonObject().
  oRes:Add("records", iCount).
  oRes:Add("file", pChar(poParams, "file", "")).
  oRes:Add("ms", etime - iStart).
  poResult = oRes.
end procedure.

/* ---------------------------------------------------------------------- */
procedure loadData:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb     as character  no-undo.
  define variable cTable  as character  no-undo.
  define variable cProg   as character  no-undo.
  define variable cFile   as character  no-undo.
  define variable lcCode  as longchar   no-undo.
  define variable iLoaded as int64      no-undo.
  define variable cErrors as longchar   no-undo.
  define variable iStart  as int64      no-undo.
  define variable oRes    as JsonObject no-undo.
  define variable oErrs   as JsonArray  no-undo.
  define variable oErr    as JsonObject no-undo.
  define variable cLine   as character  no-undo.
  define variable i       as integer    no-undo.

  iStart = etime.
  cDb    = checkDb(pChar(poParams, "db", "")).
  cTable = checkTableName(cDb, pChar(poParams, "table", "")).
  checkWritable(cDb, cTable).
  cFile = pChar(poParams, "file", "").
  if search(cFile) = ? then undo, throw new Progress.Lang.AppError(substitute("File not found: &1", cFile), 0).

  lcCode =
    "define input  parameter pcFile     as character no-undo.~n" +
    "define input  parameter plTriggers as logical   no-undo.~n" +
    "define input  parameter plDryRun   as logical   no-undo.~n" +
    "define input  parameter piMaxErr   as integer   no-undo.~n" +
    "define output parameter piLoaded   as int64     no-undo.~n" +
    "define output parameter pcErrors   as longchar  no-undo.~n" +
    "define variable iLine as integer no-undo.~n" +
    "define variable iErr  as integer no-undo.~n" +
    "define variable i     as integer no-undo.~n" +
    (if pLog(poParams, "disableTriggers", false) then "disable triggers for load of &T.~n" else "") +
    "input from value(pcFile).~n" +
    "blkAll: do transaction:~n" +
    "  repeat on error undo, leave on endkey undo, leave:~n" +
    "    iLine = iLine + 1.~n" +
    "    do transaction on error undo, leave:~n" +
    "      create &T.~n" +
    "      import &T no-error.~n" +
    "      if error-status:error then do:~n" +
    "        do i = 1 to error-status:num-messages:~n" +
    "          pcErrors = pcErrors + string(iLine) + chr(1) + error-status:get-message(i) + chr(2).~n" +
    "        end.~n" +
    "        iErr = iErr + 1.~n" +
    "        undo, leave.~n" +
    "      end.~n" +
    "      validate &T no-error.~n" +
    "      if error-status:error then do:~n" +
    "        pcErrors = pcErrors + string(iLine) + chr(1) + error-status:get-message(1) + chr(2).~n" +
    "        iErr = iErr + 1.~n" +
    "        undo, leave.~n" +
    "      end.~n" +
    "      release &T no-error.~n" +
    "      if error-status:error then do:~n" +
    "        pcErrors = pcErrors + string(iLine) + chr(1) + error-status:get-message(1) + chr(2).~n" +
    "        iErr = iErr + 1.~n" +
    "        undo, leave.~n" +
    "      end.~n" +
    "      piLoaded = piLoaded + 1.~n" +
    "    end.~n" +
    "    if piMaxErr > 0 and iErr >= piMaxErr then leave.~n" +
    "  end.~n" +
    "  if plDryRun then undo blkAll, leave blkAll.~n" +
    "end.~n" +
    "input close.~n".
  lcCode = replace(lcCode, "&T", cDb + "." + cTable).

  cProg = tempProgram("ddload").
  run writeProgram(cProg, lcCode).
  do on error undo, throw:
    run value(cProg) (cFile, not pLog(poParams, "disableTriggers", false), pLog(poParams, "dryRun", false), pInt(poParams, "stopAfterErrors", 100), output iLoaded, output cErrors).
    finally:
      os-delete value(cProg).
    end finally.
  end.

  oErrs = new JsonArray().
  do i = 1 to num-entries(cErrors, chr(2)) - 1:
    cLine = entry(i, cErrors, chr(2)).
    oErr = new JsonObject().
    oErr:Add("line", integer(entry(1, cLine, chr(1)))).
    oErr:Add("message", entry(2, cLine, chr(1))).
    oErrs:Add(oErr).
  end.
  oRes = new JsonObject().
  oRes:Add("loaded", iLoaded).
  oRes:Add("errors", oErrs).
  oRes:Add("dryRun", pLog(poParams, "dryRun", false)).
  oRes:Add("ms", etime - iStart).
  poResult = oRes.
end procedure.

/* ---------------------------------------------------------------------- */
procedure dumpDf:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb     as character  no-undo.
  define variable cTables as character  no-undo.
  define variable cFile   as character  no-undo.
  define variable oRes    as JsonObject no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  cTables = pChar(poParams, "tables", "ALL").
  cFile = pChar(poParams, "file", "").
  create alias "DICTDB" for database value(cDb).
  run prodict/dump_df.p (cTables, cFile, "").
  oRes = new JsonObject().
  oRes:Add("file", cFile).
  poResult = oRes.
end procedure.

/* ---------------------------------------------------------------------- */
procedure saveMany:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb      as character  no-undo.
  define variable cTable   as character  no-undo.
  define variable hBuffer  as handle     no-undo.
  define variable oRecs    as JsonArray  no-undo.
  define variable oErrs    as JsonArray  no-undo.
  define variable oErr     as JsonObject no-undo.
  define variable oRowids  as JsonArray  no-undo.
  define variable oRes     as JsonObject no-undo.
  define variable iCreated as integer    no-undo.
  define variable lDryRun  as logical    no-undo.
  define variable rSaved   as rowid      no-undo.
  define variable i        as integer    no-undo.

  cDb    = checkDb(pChar(poParams, "db", "")).
  cTable = pChar(poParams, "table", "").
  checkWritable(cDb, cTable).
  lDryRun = pLog(poParams, "dryRun", false).
  oRecs = poParams:GetJsonArray("records").
  oErrs = new JsonArray().
  oRowids = new JsonArray().
  create buffer hBuffer for table cDb + "." + cTable.
  if pLog(poParams, "disableTriggers", false) then hBuffer:disable-load-triggers(false).

  blkAll:
  do transaction:
    do i = 1 to oRecs:Length:
      do transaction on error undo, leave:
        hBuffer:buffer-create().
        run assignValues in this-procedure (hBuffer, oRecs:GetJsonObject(i):GetJsonObject("values")).
        hBuffer:buffer-validate().
        rSaved = hBuffer:rowid.
        hBuffer:buffer-release().
        iCreated = iCreated + 1.
        oRowids:Add(string(rSaved)).
        catch e as Progress.Lang.Error:
          oErr = new JsonObject().
          oErr:Add("index", i).
          oErr:Add("message", e:GetMessage(1)).
          oErrs:Add(oErr).
          undo, leave.
        end catch.
      end.
    end.
    if lDryRun then undo blkAll, leave blkAll.
  end.
  oRes = new JsonObject().
  oRes:Add("created", iCreated).
  oRes:Add("errors", oErrs).
  oRes:Add("rowids", (if lDryRun then new JsonArray() else oRowids)).
  oRes:Add("dryRun", lDryRun).
  poResult = oRes.
  finally:
    if valid-handle(hBuffer) then delete object hBuffer.
  end finally.
end procedure.

/* field[n] aware assign (same as crud.p) */
procedure assignValues:
  define input parameter phBuffer as handle     no-undo.
  define input parameter poValues as JsonObject no-undo.

  define variable cKeys  as character no-undo extent.
  define variable cName  as character no-undo.
  define variable hField as handle    no-undo.
  define variable iExt   as integer   no-undo.
  define variable oArr   as JsonArray no-undo.
  define variable i      as integer   no-undo.
  define variable j      as integer   no-undo.

  cKeys = poValues:GetNames().
  do i = 1 to extent(cKeys):
    assign cName = cKeys[i] iExt = 0.
    if cName matches "*[*]" then
      assign
        iExt  = integer(substring(cName, index(cName, "[") + 1, length(cName) - index(cName, "[") - 1))
        cName = substring(cName, 1, index(cName, "[") - 1).
    hField = phBuffer:buffer-field(cName) no-error.
    if not valid-handle(hField) then
      undo, throw new Progress.Lang.AppError(substitute("Unknown field '&1'", cName), 0).
    oArr = valueArray(poValues, cKeys[i]).
    do on error undo, throw:
      if hField:extent > 0 and iExt = 0 then do j = 1 to min(oArr:Length, hField:extent):
        run assignFromJson(hField, j, oArr, j).
      end.
      else run assignFromJson(hField, iExt, oArr, 1).
      catch e as Progress.Lang.Error:
        undo, throw new Progress.Lang.AppError(substitute("&1: &2", cKeys[i], e:GetMessage(1)), 0).
      end catch.
    end.
  end.
end procedure.
