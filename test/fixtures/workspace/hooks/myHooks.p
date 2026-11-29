/*------------------------------------------------------------------------
  Example hooks procedure for OpenEdge ABL - Database Manager (used by the tests).
  Every hook has the same signature: input context, output result.
------------------------------------------------------------------------*/
using Progress.Json.ObjectModel.JsonObject.

define variable gcLog as character no-undo.
gcLog = session:temp-directory + "/ddhooks.log".

procedure logLine:
  define input parameter pcText as character no-undo.
  output to value(gcLog) append.
  put unformatted pcText skip.
  output close.
end procedure.

procedure StartDatabaseManager:
  define input  parameter poContext as JsonObject no-undo.
  define output parameter poResult  as JsonObject no-undo.
  run logLine("start").
end procedure.

/* Poor man's multi-tenancy: only customers below 3100 */
procedure CustomQuery:
  define input  parameter poContext as JsonObject no-undo.
  define output parameter poResult  as JsonObject no-undo.
  define variable cQuery as character no-undo.
  if poContext:GetCharacter("table") <> "Customer" then return.
  cQuery = poContext:GetCharacter("query").
  poResult = new JsonObject().
  if index(cQuery, " where ") > 0 then
    poResult:Add("query", replace(cQuery, " where ", " where Customer.CustNum < 3100 and ")).
  else
    poResult:Add("query", replace(cQuery, " no-lock", " no-lock where Customer.CustNum < 3100")).
end procedure.

procedure QueryOpen:
  define input  parameter poContext as JsonObject no-undo.
  define output parameter poResult  as JsonObject no-undo.
  run logLine("query " + poContext:GetCharacter("query")).
end procedure.

procedure CustomFormat:
  define input  parameter poContext as JsonObject no-undo.
  define output parameter poResult  as JsonObject no-undo.
  if poContext:GetCharacter("field") = "Balance" then do:
    poResult = new JsonObject().
    poResult:Add("format", ">>>>>>9").
  end.
end procedure.

procedure CustomShowField:
  define input  parameter poContext as JsonObject no-undo.
  define output parameter poResult  as JsonObject no-undo.
  poResult = new JsonObject().
  poResult:Add("show", poContext:GetCharacter("field") <> "Comments").
end procedure.

procedure GetFilterValue:
  define input  parameter poContext as JsonObject no-undo.
  define output parameter poResult  as JsonObject no-undo.
  if poContext:GetCharacter("table") = "Customer" and poContext:GetCharacter("field") = "Country" then do:
    poResult = new JsonObject().
    poResult:Add("value", "USA").
  end.
end procedure.

procedure SaveFilterValue:
  define input  parameter poContext as JsonObject no-undo.
  define output parameter poResult  as JsonObject no-undo.
  run logLine("filter " + poContext:GetCharacter("field") + "=" + poContext:GetCharacter("value")).
end procedure.

procedure PreSave:
  define input  parameter poContext as JsonObject no-undo.
  define output parameter poResult  as JsonObject no-undo.
  define variable oValues as JsonObject no-undo.
  oValues = poContext:GetJsonObject("values").
  if oValues:Has("Name") and oValues:GetCharacter("Name") = "forbidden" then do:
    poResult = new JsonObject().
    poResult:Add("veto", "The name 'forbidden' is not allowed (PreSave hook)").
  end.
end procedure.

procedure PreDelete:
  define input  parameter poContext as JsonObject no-undo.
  define output parameter poResult  as JsonObject no-undo.
  define variable oValues as JsonObject no-undo.
  oValues = poContext:GetJsonObject("values").
  if poContext:GetCharacter("table") = "Customer" and oValues:GetInteger("CustNum") = 3000 then do:
    poResult = new JsonObject().
    poResult:Add("veto", "Customer 3000 is protected (PreDelete hook)").
  end.
end procedure.

procedure CustomDump:
  define input  parameter poContext as JsonObject no-undo.
  define output parameter poResult  as JsonObject no-undo.
  run logLine("dump " + poContext:GetCharacter("file")).
end procedure.

/* A failing hook must never break ABL Database Manager */
procedure Broken:
  define input  parameter poContext as JsonObject no-undo.
  define output parameter poResult  as JsonObject no-undo.
  undo, throw new Progress.Lang.AppError("boom", 0).
end procedure.
