/*------------------------------------------------------------------------
  ABLUnit tests of abl/dd/monitor.p: the VST queries release their dynamic
  buffers and queries on every path, also when a scan is interrupted.
  Database: DD_TEST_DB (set by test/integration/ablunit.test.ts).
------------------------------------------------------------------------*/
block-level on error undo, throw.

using OpenEdge.Core.Assert.

define variable hMon as handle no-undo.
define variable lDb  as logical no-undo.

/* Dynamic buffers + queries of the session */
function dynamicObjects returns integer ():
  define variable h as handle  no-undo.
  define variable n as integer no-undo.
  h = session:first-buffer.
  do while valid-handle(h):
    n = n + 1.
    h = h:next-sibling.
  end.
  h = session:first-query.
  do while valid-handle(h):
    n = n + 1.
    h = h:next-sibling.
  end.
  return n.
end function.

@Before.
procedure connectDb:
  if os-getenv("DD_TEST_DB") > "" and not connected("mon") then
    connect value(substitute("-db &1 -ld mon -1", os-getenv("DD_TEST_DB"))).
  lDb = connected("mon").
  run dd/monitor.p persistent set hMon.
end procedure.

@After.
procedure disconnectDb:
  if valid-handle(hMon) then delete procedure hMon.
  if connected("mon") then disconnect "mon".
end procedure.

@Test.
procedure rowsReadsTheVst:
  define variable oRows as Progress.Json.ObjectModel.JsonArray no-undo.
  define variable n     as integer no-undo.
  if not lDb then return.
  n = dynamicObjects().
  oRows = dynamic-function("rows" in hMon, "mon", "_Connect", "where _Connect._Connect-Usr <> ?", "usr=_Connect-Usr", 10).
  Assert:IsTrue(oRows:Length >= 1).
  Assert:Equals(n, dynamicObjects()).
end procedure.

@Test.
procedure rowsReleasesTheQueryWhenTheScanFails:
  define variable n       as integer no-undo.
  define variable lFailed as logical no-undo.
  if not lDb then return.
  n = dynamicObjects().
  /* the same key twice: JsonObject:Add fails on the first row, in the middle of the scan */
  do on error undo, throw:
    dynamic-function("rows" in hMon, "mon", "_Connect", "where _Connect._Connect-Usr <> ?", "a=_Connect-Usr,a=_Connect-Usr", 10).
    catch e as Progress.Lang.Error:
      lFailed = true.
    end catch.
  end.
  Assert:IsTrue(lFailed).
  Assert:Equals(n, dynamicObjects()).
end procedure.

@Test.
procedure openVstReleasesTheHandlesWhenThePrepareFails:
  define variable n       as integer no-undo.
  define variable lFailed as logical no-undo.
  if not lDb then return.
  n = dynamicObjects().
  do on error undo, throw:
    dynamic-function("openVst" in hMon, "mon", "_Connect", "where no such field = 1").
    catch e as Progress.Lang.Error:
      lFailed = true.
    end catch.
  end.
  Assert:IsTrue(lFailed).
  Assert:Equals(n, dynamicObjects()).
end procedure.
