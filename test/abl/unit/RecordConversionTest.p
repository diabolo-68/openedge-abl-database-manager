/*------------------------------------------------------------------------
  ABLUnit tests of the conversions in abl/dd/record.i and abl/dd/json.i
------------------------------------------------------------------------*/
block-level on error undo, throw.

using OpenEdge.Core.Assert.

{dd/json.i}
{dd/record.i}

@Test.
procedure isoDateParses:
  Assert:Equals(date(2, 29, 2024), isoDate("2024-02-29")).
  Assert:Equals(date(12, 31, 1999), isoDate("1999-12-31T23:59:59")).
end procedure.

@Test(expected="Progress.Lang.AppError").
procedure isoDateRejectsShortText:
  isoDate("2024-1").
end procedure.

@Test.
procedure isoTimeReturnsMilliseconds:
  Assert:Equals(0, isoTime("2024-01-01")).
  Assert:Equals((10 * 3600 + 11 * 60 + 12) * 1000 + 345, isoTime("2024-01-01T10:11:12.345")).
  Assert:Equals((8 * 3600 + 30 * 60) * 1000, isoTime("2024-01-01T08:30")).
end procedure.

@Test.
procedure isoOffsetReadsTimeZones:
  Assert:Equals(60, isoOffset("2024-01-01T10:00:00.000+01:00")).
  Assert:Equals(-330, isoOffset("2024-01-01T10:00:00-05:30")).
  Assert:Equals(0, isoOffset("2024-01-01T10:00:00Z")).
end procedure.

@Test.
procedure parametersHaveDefaults:
  define variable oParams as Progress.Json.ObjectModel.JsonObject no-undo.
  oParams = new Progress.Json.ObjectModel.JsonObject().
  oParams:Add("a", "x").
  oParams:Add("n", 5).
  oParams:AddNull("z").
  Assert:Equals("x", pChar(oParams, "a", "d")).
  Assert:Equals("d", pChar(oParams, "z", "d")).
  Assert:Equals("d", pChar(oParams, "missing", "d")).
  Assert:Equals(5, pInt(oParams, "n", 0)).
  Assert:IsTrue(pLog(oParams, "missing", true)).
end procedure.

@Test.
procedure assignConvertsJsonValues:
  define variable hTT  as handle no-undo.
  define variable hBuf as handle no-undo.
  define variable oArr as Progress.Json.ObjectModel.JsonArray no-undo.
  create temp-table hTT.
  hTT:add-new-field("i", "integer").
  hTT:add-new-field("d", "decimal", 0, "", 0, "", "").
  hTT:add-new-field("l", "logical").
  hTT:add-new-field("dt", "date").
  hTT:add-new-field("c", "character").
  hTT:temp-table-prepare("tt").
  hBuf = hTT:default-buffer-handle.
  hBuf:buffer-create().
  oArr = new Progress.Json.ObjectModel.JsonArray().
  oArr:AddNumber("42").
  oArr:Add("12.5").
  oArr:Add("yes").
  oArr:Add("2024-03-05").
  oArr:AddNull().
  run assignFromJson(hBuf:buffer-field("i"), 0, oArr, 1).
  run assignFromJson(hBuf:buffer-field("d"), 0, oArr, 2).
  run assignFromJson(hBuf:buffer-field("l"), 0, oArr, 3).
  run assignFromJson(hBuf:buffer-field("dt"), 0, oArr, 4).
  run assignFromJson(hBuf:buffer-field("c"), 0, oArr, 5).
  Assert:Equals(42, integer(hBuf::i)).
  Assert:Equals(12.5, decimal(hBuf::d)).
  Assert:IsTrue(logical(hBuf::l)).
  Assert:Equals(date(3, 5, 2024), date(hBuf::dt)).
  Assert:IsUnknown(hBuf::c).
  finally:
    delete object hTT no-error.
  end finally.
end procedure.
