/*------------------------------------------------------------------------
  ddServer.p — OpenEdge ABL - Database Manager ABL backend.

  Started by the VS Code extension as:
    _progres -b -p ddServer.p -param <config.json> ...

  The config file (deleted after reading) contains:
    { "port": 12345, "token": "...", "propath": [...], "databases": [...],
      "procedures": [...], "timeout": 60, "hooks": "path/to/hooks.p" }

  The backend connects back to the extension on 127.0.0.1:<port> and then
  serves JSON-RPC style requests framed as:
    10 ASCII digits (payload byte length) + UTF-8 JSON payload
------------------------------------------------------------------------*/
block-level on error undo, throw.

using Progress.Json.ObjectModel.JsonArray.
using Progress.Json.ObjectModel.JsonObject.
using Progress.Json.ObjectModel.JsonConstruct.
using Progress.Json.ObjectModel.ObjectModelParser.

{dd/json.i}

define variable ghSocket   as handle     no-undo.
define variable goConfig   as JsonObject no-undo.
define variable goParser   as ObjectModelParser no-undo.
define variable giTimeout  as integer    no-undo initial 60.
define variable glRunning  as logical    no-undo initial true.
define variable gcLibs     as character  no-undo initial "session,schema,query,crud,dump,hooks,monitor".

define temp-table ttLib no-undo
  field cName as character
  field hProc as handle
  index ix is primary unique cName.

/* ---------------------------------------------------------------------- */
/* Socket I/O                                                             */
/* ---------------------------------------------------------------------- */
procedure ddSend:
  define input parameter poMsg as JsonObject no-undo.

  define variable lcText as longchar no-undo.
  define variable mData  as memptr   no-undo.
  define variable mHead  as memptr   no-undo.
  define variable iLen   as integer  no-undo.

  fix-codepage(lcText) = "UTF-8".
  poMsg:Write(input-output lcText, false).
  copy-lob from lcText to mData.
  iLen = get-size(mData).
  set-size(mHead) = 10.
  put-string(mHead, 1, 10) = string(iLen, "9999999999").
  ghSocket:write(mHead, 1, 10).
  if iLen > 0 then ghSocket:write(mData, 1, iLen).

  finally:
    set-size(mData) = 0.
    set-size(mHead) = 0.
  end finally.
end procedure.

/* Reads one framed message, returns ? when the connection is closed */
function readMessage returns JsonObject ():
  define variable mHead  as memptr   no-undo.
  define variable mBody  as memptr   no-undo.
  define variable iLen   as integer  no-undo.
  define variable iRead  as integer  no-undo.
  define variable lcText as longchar no-undo.

  set-size(mHead) = 10.
  ghSocket:read(mHead, 1, 10, 1 /* READ-EXACT-NUM */) no-error.
  if error-status:error or ghSocket:bytes-read < 10 then return ?.
  iLen = integer(get-string(mHead, 1, 10)).
  if iLen <= 0 then return new JsonObject().

  set-size(mBody) = iLen.
  do while iRead < iLen:
    ghSocket:read(mBody, iRead + 1, iLen - iRead, 1) no-error.
    if error-status:error or ghSocket:bytes-read = 0 then return ?.
    iRead = iRead + ghSocket:bytes-read.
  end.

  fix-codepage(lcText) = "UTF-8".
  copy-lob from mBody to lcText.
  return cast(goParser:Parse(lcText), JsonObject).

  finally:
    set-size(mHead) = 0.
    set-size(mBody) = 0.
  end finally.
end function.

/* Server -> client notification (no id), used for progress reporting */
procedure ddNotify:
  define input parameter pcMethod as character  no-undo.
  define input parameter poParams as JsonObject no-undo.

  define variable oMsg as JsonObject no-undo.
  oMsg = new JsonObject().
  oMsg:Add("method", pcMethod).
  oMsg:Add("params", poParams).
  run ddSend(oMsg).
end procedure.

/* ---------------------------------------------------------------------- */
/* Errors                                                                 */
/* ---------------------------------------------------------------------- */
function errorObject returns JsonObject (piCode as integer, pcMessage as character, poErr as Progress.Lang.Error):
  define variable oErr  as JsonObject no-undo.
  define variable oList as JsonArray  no-undo.
  define variable oItem as JsonObject no-undo.
  define variable i     as integer    no-undo.
  define variable cMsg  as character  no-undo.

  oErr  = new JsonObject().
  oList = new JsonArray().
  if valid-object(poErr) then do:
    if type-of(poErr, Progress.Lang.AppError) and cast(poErr, Progress.Lang.AppError):ReturnValue > "" then
      cMsg = cast(poErr, Progress.Lang.AppError):ReturnValue.
    do i = 1 to poErr:NumMessages:
      oItem = new JsonObject().
      oItem:Add("num", poErr:GetMessageNum(i)).
      oItem:Add("msg", poErr:GetMessage(i)).
      oList:Add(oItem).
      if cMsg = "" then cMsg = poErr:GetMessage(i).
      else if i > 1 or cMsg <> poErr:GetMessage(i) then cMsg = cMsg + "~n" + poErr:GetMessage(i).
    end.
  end.
  if cMsg = "" then cMsg = pcMessage.
  oErr:Add("code", piCode).
  oErr:Add("message", (if cMsg = ? then "Unknown error" else cMsg)).
  oErr:Add("abl", oList).
  return oErr.
end function.

/* ---------------------------------------------------------------------- */
/* Dispatch                                                               */
/* ---------------------------------------------------------------------- */
procedure dispatch:
  define input parameter poReq as JsonObject no-undo.

  define variable oResp    as JsonObject    no-undo.
  define variable oParams  as JsonObject    no-undo.
  define variable oResult  as JsonConstruct no-undo.
  define variable cMethod  as character     no-undo.
  define variable cLib     as character     no-undo.
  define variable cProc    as character     no-undo.
  define variable iTimeout as integer       no-undo.

  oResp = new JsonObject().
  if poReq:Has("id") then oResp:Add("id", poReq:GetInteger("id")).

  blkDispatch:
  do on error undo, leave:
    cMethod = poReq:GetCharacter("method").
    if poReq:Has("params") and poReq:GetType("params") = 4 /* object */ then
      oParams = poReq:GetJsonObject("params").
    else oParams = new JsonObject().
    iTimeout = pInt(oParams, "timeout", giTimeout).

    if cMethod = "session.shutdown" then do:
      glRunning = false.
      oResp:Add("result", new JsonObject()).
      leave blkDispatch.
    end.

    cLib  = entry(1, cMethod, ".").
    cProc = entry(2, cMethod, ".") no-error.
    find ttLib where ttLib.cName = cLib no-error.
    if not available ttLib or not valid-handle(ttLib.hProc) or lookup(cProc, ttLib.hProc:internal-entries) = 0 then do:
      oResp:Add("error", errorObject(-32601, substitute("Unknown method '&1'", cMethod), ?)).
      leave blkDispatch.
    end.

    do stop-after iTimeout on error undo, throw:
      run value(cProc) in ttLib.hProc (input oParams, output oResult).
    end.
    if not valid-object(oResult) then oResp:AddNull("result").
    else if type-of(oResult, JsonArray) then oResp:Add("result", cast(oResult, JsonArray)).
    else oResp:Add("result", cast(oResult, JsonObject)).

    catch eStopAfter as Progress.Lang.StopAfter:
      oResp:Add("error", errorObject(-32001, substitute("Request stopped after &1 second(s) (ablDbManager.backend.requestTimeout)", iTimeout), ?)).
    end catch.
    catch eStop as Progress.Lang.Stop:
      oResp:Add("error", errorObject(-32002, "Request interrupted by a STOP condition", ?)).
    end catch.
    catch eErr as Progress.Lang.Error:
      oResp:Add("error", errorObject((if type-of(eErr, Progress.Lang.AppError) then 1 else 2), "ABL error", eErr)).
    end catch.
  end.

  run ddSend(oResp).
end procedure.

/* ---------------------------------------------------------------------- */
/* Startup                                                                */
/* ---------------------------------------------------------------------- */
procedure runProcedures:
  define input parameter plInit as logical no-undo.

  define variable oProcs as JsonArray  no-undo.
  define variable oProc  as JsonObject no-undo.
  define variable cMode  as character  no-undo.
  define variable hProc  as handle     no-undo.
  define variable i      as integer    no-undo.

  if not goConfig:Has("procedures") then return.
  oProcs = goConfig:GetJsonArray("procedures").
  do i = 1 to oProcs:Length:
    oProc = oProcs:GetJsonObject(i).
    cMode = pChar(oProc, "mode", "once").
    if (cMode = "init") <> plInit then next.
    do on error undo, leave:
      log-manager:write-message(substitute("Startup procedure &1 (&2)", oProc:GetCharacter("name"), cMode), "DD").
      case cMode:
        when "init" or when "once" then run value(oProc:GetCharacter("name")).
        when "persistent" then run value(oProc:GetCharacter("name")) persistent.
        when "super" then do:
          run value(oProc:GetCharacter("name")) persistent set hProc.
          session:add-super-procedure(hProc).
        end.
      end case.
      catch e as Progress.Lang.Error:
        log-manager:write-message(substitute("Startup procedure &1 failed: &2", oProc:GetCharacter("name"), e:GetMessage(1)), "DD").
      end catch.
    end.
  end.
end procedure.

define variable oPropath as JsonArray  no-undo.
define variable oHello   as JsonObject no-undo.
define variable oReq     as JsonObject no-undo.
define variable oDbs     as JsonArray  no-undo.
define variable oStatus  as JsonObject no-undo.
define variable i        as integer    no-undo.
define variable cLibDir  as character  no-undo.

session:add-super-procedure(this-procedure).
session:error-stack-trace = true.
/* The protocol and generated WHERE phrases use "." as decimal point, whatever -E / -numdec says */
session:numeric-format = "AMERICAN".
goParser = new ObjectModelParser().
goConfig = cast(goParser:ParseFile(session:parameter), JsonObject).
os-delete value(session:parameter).
giTimeout = pInt(goConfig, "timeout", 60).

/* PROPATH: backend dir first, then the project propath (same as the ABL extension) */
cLibDir = replace(this-procedure:file-name, "~\", "/").
cLibDir = substring(cLibDir, 1, r-index(cLibDir, "/") - 1).
if goConfig:Has("propath") then do:
  oPropath = goConfig:GetJsonArray("propath").
  do i = oPropath:Length to 1 by -1:
    propath = oPropath:GetCharacter(i) + "," + propath.
  end.
end.
if cLibDir > "" then propath = cLibDir + "," + propath.
log-manager:write-message("PROPATH: " + propath, "DD").

run runProcedures(true).

/* Load libraries */
do i = 1 to num-entries(gcLibs):
  do on error undo, leave:
    create ttLib.
    ttLib.cName = entry(i, gcLibs).
    run value("dd/" + ttLib.cName + ".p") persistent set ttLib.hProc.
    catch e as Progress.Lang.Error:
      log-manager:write-message(substitute("Library &1 not loaded: &2", ttLib.cName, e:GetMessage(1)), "DD").
      delete ttLib.
    end catch.
  end.
end.

/* Initial database connections */
oDbs = new JsonArray().
if goConfig:Has("databases") then do:
  find ttLib where ttLib.cName = "session".
  run connectAll in ttLib.hProc (goConfig:GetJsonArray("databases"), output oDbs).
end.

run runProcedures(false).

/* Customisation hooks (ablDbManager.hooks.procedure) */
if pChar(goConfig, "hooks", "") > "" then do:
  find ttLib where ttLib.cName = "hooks" no-error.
  if available ttLib then run init in ttLib.hProc (pChar(goConfig, "hooks", "")).
end.

/* Connect back to the extension */
create socket ghSocket.
ghSocket:connect(substitute("-H 127.0.0.1 -S &1", goConfig:GetInteger("port"))).
ghSocket:set-socket-option("TCP-NODELAY", "TRUE").

oHello = new JsonObject().
oHello:Add("token", goConfig:GetCharacter("token")).
oHello:Add("proversion", proversion(1)).
oHello:Add("propath", propath).
oHello:Add("databases", oDbs).
run ddNotify("hello", oHello).

do while glRunning:
  oReq = readMessage().
  if not valid-object(oReq) then leave.
  run dispatch(oReq).
end.

catch e as Progress.Lang.Error:
  log-manager:write-message("Fatal backend error: " + e:GetMessage(1), "DD").
end catch.
finally:
  if valid-handle(ghSocket) then do:
    if ghSocket:connected() then ghSocket:disconnect() no-error.
    delete object ghSocket no-error.
  end.
  quit.
end finally.
