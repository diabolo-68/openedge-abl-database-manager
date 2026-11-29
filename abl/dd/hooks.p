/*------------------------------------------------------------------------
  dd/hooks.p — customisation hooks (the DataDigger "myDataDigger.p").

  The hooks procedure (setting ablDbManager.hooks.procedure) is run
  persistent. It may implement any of these internal procedures, all with
  the same signature (like the OpenEdge ABL extension compile hooks):

    procedure <Hook>:
      define input  parameter poContext as Progress.Json.ObjectModel.JsonObject no-undo.
      define output parameter poResult  as Progress.Json.ObjectModel.JsonObject no-undo.
    end procedure.

  Hook             context                         result (optional)
  ---------------  ------------------------------  ------------------------
  StartDatabaseManager  { databases }                   -
  CustomQuery      { db, table, query }            { query }   rewritten query
  QueryOpen        { db, table, query }            -
  CustomFormat     { db, table, field, format }    { format }
  CustomShowField  { db, table, field }            { show }    false = hidden
  GetFilterValue   { db, table, field }            { value }   initial filter
  SaveFilterValue  { db, table, field, value }     -
  PreSave          { db, table, action, values }   { veto }    message = refuse
  PreDelete        { db, table, values }           { veto }
  CustomDump       { db, table, file }             -
------------------------------------------------------------------------*/
block-level on error undo, throw.

{dd/json.i}

define variable ghHooks   as handle    no-undo.
define variable gcFile    as character no-undo.
define variable gcError   as character no-undo.
define variable gcEntries as character no-undo.

function hasHook returns logical (pcName as character):
  return valid-handle(ghHooks) and lookup(pcName, gcEntries) > 0.
end function.

/* Calls a hook, returns its result (or ?) — hook errors are logged, never fatal */
function callHook returns JsonObject (pcName as character, poContext as JsonObject):
  define variable oResult as JsonObject no-undo.
  if not hasHook(pcName) then return ?.
  do on error undo, leave on stop undo, leave:
    run value(pcName) in ghHooks (input poContext, output oResult).
    catch e as Progress.Lang.Error:
      log-manager:write-message(substitute("Hook &1 failed: &2", pcName, e:GetMessage(1)), "DD").
      oResult = ?.
    end catch.
  end.
  return oResult.
end function.

function ctx returns JsonObject (pcDb as character, pcTable as character):
  define variable o as JsonObject no-undo.
  o = new JsonObject().
  o:Add("db", pcDb).
  o:Add("table", pcTable).
  return o.
end function.

/* Called by ddServer at startup when a hooks procedure is configured */
procedure init:
  define input parameter pcFile as character no-undo.

  define variable oStart as JsonObject no-undo.
  define variable oDbs   as JsonArray  no-undo.
  define variable i      as integer    no-undo.

  gcFile = pcFile.
  do on error undo, leave on stop undo, leave:
    run value(pcFile) persistent set ghHooks.
    gcEntries = ghHooks:internal-entries.
    catch e as Progress.Lang.Error:
      gcError = e:GetMessage(1).
      log-manager:write-message(substitute("Hooks procedure &1 not loaded: &2", pcFile, gcError), "DD").
    end catch.
  end.
  if not valid-handle(ghHooks) then do:
    if gcError = "" then gcError = substitute("Hooks procedure &1 could not be run", pcFile).
    return.
  end.
  log-manager:write-message(substitute("Hooks procedure &1 loaded: &2", pcFile, gcEntries), "DD").

  subscribe procedure this-procedure to "ddCustomQuery" anywhere run-procedure "onCustomQuery".
  subscribe procedure this-procedure to "ddQueryOpen" anywhere run-procedure "onQueryOpen".
  subscribe procedure this-procedure to "ddCustomFormat" anywhere run-procedure "onCustomFormat".
  subscribe procedure this-procedure to "ddPreSave" anywhere run-procedure "onPreSave".
  subscribe procedure this-procedure to "ddPreDelete" anywhere run-procedure "onPreDelete".
  subscribe procedure this-procedure to "ddCustomDump" anywhere run-procedure "onCustomDump".

  oStart = new JsonObject().
  oDbs = new JsonArray().
  do i = 1 to num-dbs:
    oDbs:Add(ldbname(i)).
  end.
  oStart:Add("databases", oDbs).
  callHook("StartDatabaseManager", oStart).
end procedure.

/* ---------------------------------------------------------------------- */
/* Event handlers (published by query.p / crud.p / dump.p)                */
/* ---------------------------------------------------------------------- */
procedure onCustomQuery:
  define input        parameter pcDb    as character no-undo.
  define input        parameter pcTable as character no-undo.
  define input-output parameter pcQuery as character no-undo.

  define variable oCtx as JsonObject no-undo.
  define variable oRes as JsonObject no-undo.
  if not hasHook("CustomQuery") then return.
  oCtx = ctx(pcDb, pcTable).
  oCtx:Add("query", pcQuery).
  oRes = callHook("CustomQuery", oCtx).
  if valid-object(oRes) and oRes:Has("query") and not oRes:IsNull("query") and oRes:GetCharacter("query") > "" then
    pcQuery = oRes:GetCharacter("query").
end procedure.

procedure onQueryOpen:
  define input parameter pcDb    as character no-undo.
  define input parameter pcTable as character no-undo.
  define input parameter pcQuery as character no-undo.

  define variable oCtx as JsonObject no-undo.
  if not hasHook("QueryOpen") then return.
  oCtx = ctx(pcDb, pcTable).
  oCtx:Add("query", pcQuery).
  callHook("QueryOpen", oCtx).
end procedure.

procedure onCustomFormat:
  define input        parameter pcDb     as character no-undo.
  define input        parameter pcTable  as character no-undo.
  define input        parameter pcField  as character no-undo.
  define input-output parameter pcFormat as character no-undo.

  define variable oCtx as JsonObject no-undo.
  define variable oRes as JsonObject no-undo.
  if not hasHook("CustomFormat") then return.
  oCtx = ctx(pcDb, pcTable).
  oCtx:Add("field", pcField).
  oCtx:Add("format", pcFormat).
  oRes = callHook("CustomFormat", oCtx).
  if valid-object(oRes) and oRes:Has("format") and not oRes:IsNull("format") and oRes:GetCharacter("format") > "" then
    pcFormat = oRes:GetCharacter("format").
end procedure.

procedure onPreSave:
  define input  parameter pcDb     as character  no-undo.
  define input  parameter pcTable  as character  no-undo.
  define input  parameter pcAction as character  no-undo.
  define input  parameter poValues as JsonObject no-undo.
  define output parameter pcVeto   as character  no-undo.

  define variable oCtx as JsonObject no-undo.
  define variable oRes as JsonObject no-undo.
  if not hasHook("PreSave") then return.
  oCtx = ctx(pcDb, pcTable).
  oCtx:Add("action", pcAction).
  oCtx:Add("values", cast(poValues:Clone(), JsonObject)).
  oRes = callHook("PreSave", oCtx).
  if valid-object(oRes) and oRes:Has("veto") and not oRes:IsNull("veto") then pcVeto = oRes:GetCharacter("veto").
end procedure.

procedure onPreDelete:
  define input  parameter pcDb     as character  no-undo.
  define input  parameter pcTable  as character  no-undo.
  define input  parameter poValues as JsonObject no-undo.
  define output parameter pcVeto   as character  no-undo.

  define variable oCtx as JsonObject no-undo.
  define variable oRes as JsonObject no-undo.
  if not hasHook("PreDelete") then return.
  oCtx = ctx(pcDb, pcTable).
  oCtx:Add("values", poValues).
  oRes = callHook("PreDelete", oCtx).
  if valid-object(oRes) and oRes:Has("veto") and not oRes:IsNull("veto") then pcVeto = oRes:GetCharacter("veto").
end procedure.

procedure onCustomDump:
  define input parameter pcDb    as character no-undo.
  define input parameter pcTable as character no-undo.
  define input parameter pcFile  as character no-undo.

  define variable oCtx as JsonObject no-undo.
  if not hasHook("CustomDump") then return.
  oCtx = ctx(pcDb, pcTable).
  oCtx:Add("file", pcFile).
  callHook("CustomDump", oCtx).
end procedure.

/* ---------------------------------------------------------------------- */
/* RPC methods                                                            */
/* ---------------------------------------------------------------------- */
procedure info:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable oRes  as JsonObject no-undo.
  define variable oList as JsonArray  no-undo.
  define variable i     as integer    no-undo.
  oRes = new JsonObject().
  oRes:Add("configured", gcFile > "").
  oRes:Add("loaded", valid-handle(ghHooks)).
  oRes:Add("file", gcFile).
  oRes:Add("error", gcError).
  oList = new JsonArray().
  do i = 1 to num-entries(gcEntries):
    oList:Add(entry(i, gcEntries)).
  end.
  oRes:Add("hooks", oList).
  poResult = oRes.
end procedure.

/* Per-field UI hints: { db, table, fields:[names] } -> { field: { format?, show?, filter? } } */
procedure columnHints:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable oRes    as JsonObject no-undo.
  define variable oHint   as JsonObject no-undo.
  define variable oCtx    as JsonObject no-undo.
  define variable oOut    as JsonObject no-undo.
  define variable oFields as JsonArray  no-undo.
  define variable cDb     as character  no-undo.
  define variable cTable  as character  no-undo.
  define variable cField  as character  no-undo.
  define variable i       as integer    no-undo.

  oRes = new JsonObject().
  poResult = oRes.
  if not valid-handle(ghHooks) then return.
  cDb = pChar(poParams, "db", "").
  cTable = pChar(poParams, "table", "").
  oFields = poParams:GetJsonArray("fields").
  do i = 1 to oFields:Length:
    cField = oFields:GetCharacter(i).
    oHint = new JsonObject().
    if hasHook("CustomShowField") then do:
      oCtx = ctx(cDb, cTable).
      oCtx:Add("field", cField).
      oOut = callHook("CustomShowField", oCtx).
      if valid-object(oOut) and oOut:Has("show") and not oOut:IsNull("show") then oHint:Add("show", oOut:GetLogical("show")).
    end.
    if hasHook("GetFilterValue") then do:
      oCtx = ctx(cDb, cTable).
      oCtx:Add("field", cField).
      oOut = callHook("GetFilterValue", oCtx).
      if valid-object(oOut) and oOut:Has("value") and not oOut:IsNull("value") and oOut:GetCharacter("value") > "" then oHint:Add("filter", oOut:GetCharacter("value")).
    end.
    if hasHook("CustomFormat") then do:
      oCtx = ctx(cDb, cTable).
      oCtx:Add("field", cField).
      oCtx:Add("format", "").
      oOut = callHook("CustomFormat", oCtx).
      if valid-object(oOut) and oOut:Has("format") and not oOut:IsNull("format") and oOut:GetCharacter("format") > "" then oHint:Add("format", oOut:GetCharacter("format")).
    end.
    if oHint:Has("show") or oHint:Has("filter") or oHint:Has("format") then oRes:Add(cField, oHint).
  end.
end procedure.

/* { db, table, filters:{ field: value } } -> SaveFilterValue per field */
procedure saveFilters:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable oFilters as JsonObject no-undo.
  define variable oCtx     as JsonObject no-undo.
  define variable cNames   as character  no-undo extent.
  define variable i        as integer    no-undo.

  poResult = new JsonObject().
  if not hasHook("SaveFilterValue") then return.
  oFilters = poParams:GetJsonObject("filters").
  cNames = oFilters:GetNames().
  do i = 1 to extent(cNames):
    oCtx = ctx(pChar(poParams, "db", ""), pChar(poParams, "table", "")).
    oCtx:Add("field", cNames[i]).
    oCtx:Add("value", oFilters:GetCharacter(cNames[i])).
    callHook("SaveFilterValue", oCtx).
  end.
end procedure.
