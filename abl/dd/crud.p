/*------------------------------------------------------------------------
  dd/crud.p — create / update / delete records.

  save     { db, table, rowid?, values:{field|field[n]: value}, original?:{...},
             disableTriggers, dryRun }  -> { rowid, recid, values }
  delete   { db, table, rowids:[...], disableTriggers } -> { deleted }
  defaults { db, table } -> { values }   initial values of a new record

  Updates lock with EXCLUSIVE-LOCK NO-WAIT and compare the "original" values
  read by the client (optimistic locking): a record changed by someone else
  since it was read is not overwritten.
------------------------------------------------------------------------*/
block-level on error undo, throw.

{dd/json.i}
{dd/record.i}

function checkDb returns character (pcDb as character):
  if pcDb = "" or pcDb = ? or not connected(pcDb) then
    undo, throw new Progress.Lang.AppError(substitute("Database '&1' is not connected", pcDb), 0).
  if dbrestrictions(pcDb) matches "*READ-ONLY*" then
    undo, throw new Progress.Lang.AppError(substitute("Database '&1' is connected read-only", pcDb), 0).
  return ldbname(pcDb).
end function.

function checkTable returns logical (pcTable as character):
  if pcTable begins "_" then
    undo, throw new Progress.Lang.AppError("System tables (metaschema / VST) cannot be changed", 0).
  return true.
end function.

/* field or field[n] → field handle + extent index */
procedure resolveKey:
  define input  parameter phBuffer as handle    no-undo.
  define input  parameter pcKey    as character no-undo.
  define output parameter phField  as handle    no-undo.
  define output parameter piExt    as integer   no-undo.

  define variable cName as character no-undo.
  cName = pcKey.
  if pcKey matches "*[*]" then
    assign
      cName = substring(pcKey, 1, index(pcKey, "[") - 1)
      piExt = integer(substring(pcKey, index(pcKey, "[") + 1, length(pcKey) - index(pcKey, "[") - 1)).
  phField = phBuffer:buffer-field(cName) no-error.
  if not valid-handle(phField) then
    undo, throw new Progress.Lang.AppError(substitute("Unknown field '&1'", cName), 0).
end procedure.

/* Assigns every key of poValues to the buffer */
procedure assignValues:
  define input parameter phBuffer as handle     no-undo.
  define input parameter poValues as JsonObject no-undo.

  define variable cKeys  as character no-undo extent.
  define variable hField as handle    no-undo.
  define variable iExt   as integer   no-undo.
  define variable oArr   as JsonArray no-undo.
  define variable i      as integer   no-undo.
  define variable j      as integer   no-undo.

  cKeys = poValues:GetNames().
  do i = 1 to extent(cKeys):
    run resolveKey(phBuffer, cKeys[i], output hField, output iExt).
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

/* Values equal? numbers numerically, strings case-sensitively */
function sameValue returns logical (poA as JsonArray, piA as integer, poB as JsonArray, piB as integer):
  if poA:IsNull(piA) or poB:IsNull(piB) then return poA:IsNull(piA) and poB:IsNull(piB).
  if poA:GetType(piA) = 2 and poB:GetType(piB) = 2 then return poA:GetDecimal(piA) = poB:GetDecimal(piB).
  if poA:GetType(piA) = 1 and poB:GetType(piB) = 1 then return compare(poA:GetCharacter(piA), "=", poB:GetCharacter(piB), "CASE-SENSITIVE").
  return poA:GetJsonText(piA) = poB:GetJsonText(piB).
end function.

/* Throws when a field changed since the client read it */
procedure checkOriginal:
  define input parameter phBuffer   as handle     no-undo.
  define input parameter poOriginal as JsonObject no-undo.

  define variable cKeys    as character no-undo extent.
  define variable hField   as handle    no-undo.
  define variable iExt     as integer   no-undo.
  define variable oOrig    as JsonArray no-undo.
  define variable oCur     as JsonArray no-undo.
  define variable cChanged as character no-undo.
  define variable i        as integer   no-undo.
  define variable j        as integer   no-undo.

  cKeys = poOriginal:GetNames().
  do i = 1 to extent(cKeys):
    run resolveKey(phBuffer, cKeys[i], output hField, output iExt).
    oOrig = valueArray(poOriginal, cKeys[i]).
    oCur = new JsonArray().
    if hField:extent > 0 and iExt = 0 then do j = 1 to hField:extent:
      run addRaw(oCur, hField, j).
    end.
    else run addRaw(oCur, hField, iExt).
    do j = 1 to min(oOrig:Length, oCur:Length):
      if not sameValue(oOrig, j, oCur, j) then do:
        cChanged = cChanged + (if cChanged > "" then ", " else "") + cKeys[i].
        leave.
      end.
    end.
  end.
  if cChanged > "" then
    undo, throw new Progress.Lang.AppError(substitute("The record was changed by another user since it was read (&1). Refresh and try again.", cChanged), 0).
end procedure.

procedure save:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb      as character  no-undo.
  define variable cTable   as character  no-undo.
  define variable cRowid   as character  no-undo.
  define variable hBuffer  as handle     no-undo.
  define variable oRes     as JsonObject no-undo.
  define variable lDryRun  as logical    no-undo.
  define variable lHook    as logical    no-undo initial true.
  define variable cVeto    as character  no-undo.
  define variable rSaved   as rowid      no-undo.

  cDb     = checkDb(pChar(poParams, "db", "")).
  cTable  = pChar(poParams, "table", "").
  checkTable(cTable).
  cRowid  = pChar(poParams, "rowid", "").
  lDryRun = pLog(poParams, "dryRun", false).
  create buffer hBuffer for table cDb + "." + cTable.
  if pLog(poParams, "disableTriggers", false) then hBuffer:disable-load-triggers(false).

  blkSave:
  do transaction on error undo, throw:
    if cRowid > "" then do:
      hBuffer:find-by-rowid(to-rowid(cRowid), exclusive-lock, no-wait) no-error.
      if hBuffer:locked then
        undo, throw new Progress.Lang.AppError("The record is locked by another user", 0).
      if not hBuffer:available then
        undo, throw new Progress.Lang.AppError("Record not found (deleted by another user?)", 0).
      if poParams:Has("original") and poParams:GetType("original") = 4 then
        run checkOriginal(hBuffer, poParams:GetJsonObject("original")).
    end.
    else hBuffer:buffer-create().

    /* PreSave hook (phase 8) may veto the change */
    publish "ddPreSave" (cDb, cTable, (if cRowid > "" then "update" else "create"), poParams:GetJsonObject("values"), output cVeto).
    if cVeto > "" then undo, throw new Progress.Lang.AppError(cVeto, 0).

    run assignValues(hBuffer, poParams:GetJsonObject("values")).
    hBuffer:buffer-validate().
    rSaved = hBuffer:rowid.
    hBuffer:buffer-release().
    hBuffer:find-by-rowid(rSaved, no-lock) no-error.

    oRes = new JsonObject().
    if hBuffer:available then do:
      oRes:Add("rowid", string(hBuffer:rowid)).
      oRes:Add("recid", integer(hBuffer:recid)).
      oRes:Add("values", recordValues(hBuffer)).
    end.
    oRes:Add("dryRun", lDryRun).
    if lDryRun then undo blkSave, leave blkSave.
  end.
  poResult = oRes.
  finally:
    if valid-handle(hBuffer) then delete object hBuffer.
  end finally.
end procedure.

/* Tables with schema delete validation can only be deleted with a static DELETE statement
   (BUFFER-DELETE raises 7347): a small program is generated and compiled on the fly. */
define temp-table ttStaticDelete no-undo
  field cTable as character
  field cProg  as character
  index ix is primary unique cTable.

procedure staticDelete:
  define input parameter pcDb    as character no-undo.
  define input parameter pcTable as character no-undo.
  define input parameter prRowid as rowid     no-undo.
  define input parameter plNoTrg as logical   no-undo.

  define variable lcCode as longchar no-undo.
  define variable cKey   as character no-undo.
  cKey = pcDb + "." + pcTable + (if plNoTrg then ":notrg" else "").
  find ttStaticDelete where ttStaticDelete.cTable = cKey no-error.
  if not available ttStaticDelete then do:
    create ttStaticDelete.
    assign
      ttStaticDelete.cTable = cKey
      ttStaticDelete.cProg  = replace(session:temp-directory, "~\", "/") + "/dddel" + guid(generate-uuid) + ".p".
    lcCode =
      "block-level on error undo, throw.~n" +
      "define input parameter prRowid as rowid no-undo.~n" +
      (if plNoTrg then "disable triggers for load of &T.~n" else "") +
      "find &T where rowid(&T) = prRowid exclusive-lock no-wait no-error.~n" +
      "if available &T then delete &T.~n".
    lcCode = replace(lcCode, "&T", pcDb + "." + pcTable).
    copy-lob from lcCode to file ttStaticDelete.cProg no-convert.
  end.
  run value(ttStaticDelete.cProg) (prRowid).
end procedure.

procedure delete:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb     as character  no-undo.
  define variable cTable  as character  no-undo.
  define variable hBuffer as handle     no-undo.
  define variable oRowids as JsonArray  no-undo.
  define variable oRes    as JsonObject no-undo.
  define variable iDone   as integer    no-undo.
  define variable i       as integer    no-undo.
  define variable cVeto   as character  no-undo.

  cDb    = checkDb(pChar(poParams, "db", "")).
  cTable = pChar(poParams, "table", "").
  checkTable(cTable).
  oRowids = poParams:GetJsonArray("rowids").
  create buffer hBuffer for table cDb + "." + cTable.
  if pLog(poParams, "disableTriggers", false) then hBuffer:disable-load-triggers(false).

  do transaction on error undo, throw:
    do i = 1 to oRowids:Length:
      hBuffer:find-by-rowid(to-rowid(oRowids:GetCharacter(i)), exclusive-lock, no-wait) no-error.
      if hBuffer:locked then
        undo, throw new Progress.Lang.AppError(substitute("Record &1 is locked by another user — nothing was deleted", i), 0).
      if not hBuffer:available then next. /* already gone */
      publish "ddPreDelete" (cDb, cTable, recordValues(hBuffer), output cVeto).
      if cVeto > "" then undo, throw new Progress.Lang.AppError(cVeto, 0).
      do on error undo, throw:
        hBuffer:buffer-delete().
        catch eDel as Progress.Lang.Error:
          if eDel:GetMessageNum(1) <> 7347 then undo, throw eDel.
          run staticDelete(cDb, cTable, hBuffer:rowid, pLog(poParams, "disableTriggers", false)).
        end catch.
      end.
      iDone = iDone + 1.
    end.
  end.
  oRes = new JsonObject().
  oRes:Add("deleted", iDone).
  poResult = oRes.
  finally:
    if valid-handle(hBuffer) then delete object hBuffer.
  end finally.
end procedure.

/* Initial values of a new record, without creating it (temp-table LIKE the table) */
procedure defaults:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb     as character  no-undo.
  define variable hBuffer as handle     no-undo.
  define variable hTT     as handle     no-undo.
  define variable hTTBuf  as handle     no-undo.
  define variable oRes    as JsonObject no-undo.

  cDb = ldbname(pChar(poParams, "db", "")).
  if cDb = ? then undo, throw new Progress.Lang.AppError("Database is not connected", 0).
  create buffer hBuffer for table cDb + "." + pChar(poParams, "table", "").
  create temp-table hTT.
  hTT:create-like(hBuffer).
  hTT:temp-table-prepare("ttDefaults").
  hTTBuf = hTT:default-buffer-handle.
  hTTBuf:buffer-create().
  oRes = new JsonObject().
  oRes:Add("values", recordValues(hTTBuf)).
  poResult = oRes.
  finally:
    if valid-handle(hTT) then delete object hTT.
    if valid-handle(hBuffer) then delete object hBuffer.
  end finally.
end procedure.
