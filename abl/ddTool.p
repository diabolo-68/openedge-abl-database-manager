/*------------------------------------------------------------------------
  ddTool.p — starts an OpenEdge tool (Data Dictionary, Data Administration,
  Procedure Editor) with the connections of an OpenEdge project.

  Started by the extension (GUI: prowin, character: _progres in a terminal):
    -p ddTool.p -param <config.json>      (the config file is deleted after reading)

  { "tool": "_dict.p", "dictdb": "s2k", "propath": [...],
    "databases": [{ "name", "connect", "aliases": [] }], "procedures": [{ "name", "mode" }],
    "result": "optional file: connection report instead of running the tool (tests)" }
------------------------------------------------------------------------*/
block-level on error undo, throw.

using Progress.Json.ObjectModel.JsonArray.
using Progress.Json.ObjectModel.JsonObject.
using Progress.Json.ObjectModel.ObjectModelParser.

define variable oConfig  as JsonObject no-undo.
define variable oList    as JsonArray  no-undo.
define variable oItem    as JsonObject no-undo.
define variable cTool    as character  no-undo.
define variable cDictDb  as character  no-undo.
define variable cResult  as character  no-undo.
define variable cErrors  as character  no-undo.
define variable cMode    as character  no-undo.
define variable hProc    as handle     no-undo.
define variable i        as integer    no-undo.
define variable j        as integer    no-undo.

/* the config holds connect strings with passwords: delete it even when it cannot be parsed */
do on error undo, throw:
  oConfig = cast(new ObjectModelParser():ParseFile(session:parameter), JsonObject).
  finally:
    os-delete value(session:parameter).
  end finally.
end.

cTool   = (if oConfig:Has("tool") then oConfig:GetCharacter("tool") else "_dict.p").
cDictDb = (if oConfig:Has("dictdb") then oConfig:GetCharacter("dictdb") else "").
cResult = (if oConfig:Has("result") then oConfig:GetCharacter("result") else "").

/* PROPATH of the project first */
if oConfig:Has("propath") then do:
  oList = oConfig:GetJsonArray("propath").
  do i = oList:Length to 1 by -1:
    propath = oList:GetCharacter(i) + "," + propath.
  end.
end.

/* "init" startup procedures run before the connections */
procedure runProcedures:
  define input parameter plInit as logical no-undo.
  define variable oProcs as JsonArray  no-undo.
  define variable oProc  as JsonObject no-undo.
  define variable cM     as character  no-undo.
  define variable hP     as handle     no-undo.
  define variable k      as integer    no-undo.
  if not oConfig:Has("procedures") then return.
  oProcs = oConfig:GetJsonArray("procedures").
  do k = 1 to oProcs:Length:
    oProc = oProcs:GetJsonObject(k).
    cM = (if oProc:Has("mode") then oProc:GetCharacter("mode") else "once").
    if (cM = "init") <> plInit then next.
    do on error undo, leave on stop undo, leave:
      case cM:
        when "persistent" then run value(oProc:GetCharacter("name")) persistent.
        when "super" then do:
          run value(oProc:GetCharacter("name")) persistent set hP.
          session:add-super-procedure(hP).
        end.
        otherwise run value(oProc:GetCharacter("name")).
      end case.
    end.
  end.
end procedure.

run runProcedures(true).

if oConfig:Has("databases") then do:
  oList = oConfig:GetJsonArray("databases").
  do i = 1 to oList:Length:
    oItem = oList:GetJsonObject(i).
    if not connected(oItem:GetCharacter("name")) then do:
      connect value(oItem:GetCharacter("connect")) no-error.
      if error-status:error then do j = 1 to error-status:num-messages:
        if error-status:get-number(j) <> 1552 then
          cErrors = cErrors + oItem:GetCharacter("name") + ": " + error-status:get-message(j) + "~n".
      end.
    end.
    if connected(oItem:GetCharacter("name")) and oItem:Has("aliases") then do j = 1 to oItem:GetJsonArray("aliases"):Length:
      create alias value(oItem:GetJsonArray("aliases"):GetCharacter(j)) for database value(oItem:GetCharacter("name")) no-error.
      if error-status:error then
        cErrors = cErrors + substitute("alias &1: &2", oItem:GetJsonArray("aliases"):GetCharacter(j), error-status:get-message(1)) + "~n".
    end.
  end.
end.

run runProcedures(false).

/* The tools work on DICTDB: point it at the database the user chose */
/* (an alias given as dictdb is resolved to its logical name first) */
if cDictDb > "" and connected(cDictDb) then do:
  create alias "DICTDB" for database value(ldbname(cDictDb)) no-error.
  if error-status:error then cErrors = cErrors + "DICTDB: " + error-status:get-message(1) + "~n".
end.

if cResult > "" then do:
  /* test mode: report what would be used by the tool */
  output to value(cResult).
  put unformatted "tool=" cTool skip.
  put unformatted "dictdb=" (if connected("DICTDB") then ldbname("DICTDB") else "?") skip.
  do i = 1 to num-dbs:
    put unformatted "db=" ldbname(i) " " dbrestrictions(i) skip.
  end.
  put unformatted "errors=" replace(cErrors, "~n", "|") skip.
  output close.
  quit.
end.

if cErrors > "" then message "Some databases could not be connected:" skip(1) cErrors view-as alert-box warning.
run value(cTool).
quit.
