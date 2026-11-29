/*------------------------------------------------------------------------
  json.i — shared helpers for the OpenEdge ABL - Database Manager backend libraries.
------------------------------------------------------------------------*/
using Progress.Json.ObjectModel.JsonArray.
using Progress.Json.ObjectModel.JsonObject.
using Progress.Json.ObjectModel.JsonConstruct.

/* Returns a character parameter, or the default when absent / null */
function pChar returns character (poParams as JsonObject, pcName as character, pcDefault as character):
  if valid-object(poParams) and poParams:Has(pcName) and not poParams:IsNull(pcName) then
    return poParams:GetCharacter(pcName).
  return pcDefault.
end function.

function pInt returns integer (poParams as JsonObject, pcName as character, piDefault as integer):
  if valid-object(poParams) and poParams:Has(pcName) and not poParams:IsNull(pcName) then
    return poParams:GetInteger(pcName).
  return piDefault.
end function.

function pLog returns logical (poParams as JsonObject, pcName as character, plDefault as logical):
  if valid-object(poParams) and poParams:Has(pcName) and not poParams:IsNull(pcName) then
    return poParams:GetLogical(pcName).
  return plDefault.
end function.

/* Throws an application error with a readable message */
procedure ddThrow:
  define input parameter pcMessage as character no-undo.
  undo, throw new Progress.Lang.AppError(pcMessage, 0).
end procedure.

/* Logical name of a connected database (an alias is resolved), or an error the user can read */
function checkDb returns character (pcDb as character):
  if pcDb = "" or pcDb = ? or not connected(pcDb) then
    undo, throw new Progress.Lang.AppError(substitute("Database '&1' is not connected", pcDb), 0).
  return ldbname(pcDb).
end function.
