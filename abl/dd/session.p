/*------------------------------------------------------------------------
  dd/session.p — session level methods: ping, info, connect, disconnect.
------------------------------------------------------------------------*/
block-level on error undo, throw.

{dd/json.i}

/* Connect one database entry { name, connect, aliases[] } and return its status */
function connectOne returns JsonObject (poDb as JsonObject):
  define variable oStatus as JsonObject no-undo.
  define variable cName   as character  no-undo.
  define variable cErrors as character  no-undo.
  define variable oAlias  as JsonArray  no-undo.
  define variable i       as integer    no-undo.

  cName = poDb:GetCharacter("name").
  oStatus = new JsonObject().
  oStatus:Add("name", cName).

  if not connected(cName) then do:
    connect value(poDb:GetCharacter("connect")) no-error.
    if error-status:error or error-status:num-messages > 0 then do:
      do i = 1 to error-status:num-messages:
        /* 1552: already connected under this name */
        if error-status:get-number(i) <> 1552 then
          cErrors = cErrors + (if cErrors > "" then "~n" else "") + error-status:get-message(i).
      end.
    end.
    if cErrors = "" and not connected(cName) then
      cErrors = substitute("Connected, but no database with logical name '&1' (use -ld &1 in the connect string)", cName).
  end.

  if connected(cName) then do:
    if poDb:Has("aliases") and poDb:GetType("aliases") = 5 then do:
      oAlias = poDb:GetJsonArray("aliases").
      do i = 1 to oAlias:Length:
        create alias value(oAlias:GetCharacter(i)) for database value(cName).
      end.
    end.
    oStatus:Add("connected", true).
    oStatus:Add("readOnly", dbrestrictions(cName) matches "*READ-ONLY*").
    oStatus:Add("dbType", dbtype(cName)).
    oStatus:Add("physicalName", pdbname(cName)).
    oStatus:Add("version", dbversion(cName)).
    oStatus:Add("codepage", dbcodepage(cName)).
  end.
  else do:
    oStatus:Add("connected", false).
    oStatus:Add("error", cErrors).
  end.
  log-manager:write-message(substitute("Connect &1: &2", cName, (if connected(cName) then "OK" else cErrors)), "DD").
  return oStatus.
end function.

procedure connectAll:
  define input  parameter poDbs    as JsonArray no-undo.
  define output parameter poResult as JsonArray no-undo.

  define variable i as integer no-undo.
  poResult = new JsonArray().
  do i = 1 to poDbs:Length:
    poResult:Add(connectOne(poDbs:GetJsonObject(i))).
  end.
end procedure.

procedure ping:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable oRes as JsonObject no-undo.
  oRes = new JsonObject().
  oRes:Add("pong", true).
  oRes:Add("time", iso-date(now)).
  define variable iEnd as int64 no-undo.
  /* busy wait (PAUSE is not interrupted by STOP-AFTER) — used by the timeout tests */
  if pInt(poParams, "sleep", 0) > 0 then do:
    iEnd = etime + pInt(poParams, "sleep", 0) * 1000.
    do while etime < iEnd:
    end.
  end.
  poResult = oRes.
end procedure.

procedure info:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable oRes as JsonObject no-undo.
  define variable oDbs as JsonArray  no-undo.
  define variable oDb  as JsonObject no-undo.
  define variable i    as integer    no-undo.

  oRes = new JsonObject().
  oRes:Add("proversion", proversion(1)).
  oRes:Add("propath", propath).
  oRes:Add("cpinternal", session:cpinternal).
  oRes:Add("userid", userid(ldbname(1))).
  oDbs = new JsonArray().
  do i = 1 to num-dbs:
    oDb = new JsonObject().
    oDb:Add("name", ldbname(i)).
    oDb:Add("physicalName", pdbname(i)).
    oDb:Add("dbType", dbtype(i)).
    oDb:Add("readOnly", dbrestrictions(i) matches "*READ-ONLY*").
    oDbs:Add(oDb).
  end.
  oRes:Add("databases", oDbs).
  poResult = oRes.
end procedure.

procedure connect:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.
  poResult = connectOne(poParams).
end procedure.

procedure disconnect:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cName as character  no-undo.
  define variable oRes  as JsonObject no-undo.

  cName = poParams:GetCharacter("name").
  if connected(cName) then disconnect value(cName).
  oRes = new JsonObject().
  oRes:Add("name", cName).
  oRes:Add("connected", connected(cName)).
  poResult = oRes.
end procedure.

/* Compiles a piece of generated code with the connected databases:
   { code, ext: "p"|"i"|"cls", className } -> { ok, messages:[{ row, message }] } */
procedure compileCheck:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDir     as character  no-undo.
  define variable cExt     as character  no-undo.
  define variable cFile    as character  no-undo.
  define variable cTarget  as character  no-undo.
  define variable cPropath as character  no-undo.
  define variable lcCode   as longchar   no-undo.
  define variable oRes     as JsonObject no-undo.
  define variable oMsgs    as JsonArray  no-undo.
  define variable oMsg     as JsonObject no-undo.
  define variable i        as integer    no-undo.

  cExt = pChar(poParams, "ext", "p").
  cDir = replace(session:temp-directory, "~\", "/") + "/ddcc" + replace(guid(generate-uuid), "-", "").
  os-create-dir value(cDir).
  lcCode = poParams:GetLongchar("code").
  if cExt = "cls" then cFile = cDir + "/" + pChar(poParams, "className", "Generated") + ".cls".
  else cFile = cDir + "/generated." + cExt.
  copy-lob from lcCode to file cFile no-convert.
  cTarget = cFile.
  if cExt = "i" then do:
    cTarget = cDir + "/wrapper.p".
    lcCode = "~{" + cFile + "~}~n".
    copy-lob from lcCode to file cTarget no-convert.
  end.

  cPropath = propath.
  propath = cDir + "," + propath.
  compile value(cTarget) save = false no-error.
  propath = cPropath.

  oRes = new JsonObject().
  oMsgs = new JsonArray().
  do i = 1 to compiler:num-messages:
    oMsg = new JsonObject().
    oMsg:Add("row", compiler:get-row(i)).
    oMsg:Add("message", compiler:get-message(i)).
    oMsg:Add("error", compiler:get-error-column(i) <> ? and not compiler:warning).
    oMsgs:Add(oMsg).
  end.
  oRes:Add("ok", not compiler:error).
  oRes:Add("messages", oMsgs).
  poResult = oRes.
  finally:
    if cFile > "" then os-delete value(cFile) no-error.
    if cTarget <> cFile and cTarget > "" then os-delete value(cTarget) no-error.
    if cDir > "" then os-delete value(cDir) recursive no-error.
  end finally.
end procedure.

/* Multi-tenancy: { db } -> { multiTenant, effective, tenants:[{ name, id, type }] } */
procedure tenants:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb    as character  no-undo.
  define variable hBuf   as handle     no-undo.
  define variable hQuery as handle     no-undo.
  define variable oRes   as JsonObject no-undo.
  define variable oList  as JsonArray  no-undo.
  define variable oT     as JsonObject no-undo.

  cDb = pChar(poParams, "db", "").
  if not connected(cDb) then undo, throw new Progress.Lang.AppError(substitute("Database '&1' is not connected", cDb), 0).
  oRes = new JsonObject().
  oList = new JsonArray().
  oRes:Add("multiTenant", is-db-multi-tenant(cDb)).
  if is-db-multi-tenant(cDb) then do:
    oRes:Add("effective", get-effective-tenant-name(cDb)).
    create buffer hBuf for table cDb + "._Tenant".
    create query hQuery.
    hQuery:set-buffers(hBuf).
    hQuery:query-prepare("for each _Tenant no-lock by _Tenant._Tenant-Name").
    hQuery:query-open().
    hQuery:get-first().
    do while not hQuery:query-off-end:
      oT = new JsonObject().
      oT:Add("name", hBuf::_Tenant-Name).
      oT:Add("id", hBuf::_TenantId).
      oT:Add("type", hBuf::_Tenant-Type).
      oList:Add(oT).
      hQuery:get-next().
    end.
    delete object hQuery.
    delete object hBuf.
  end.
  else oRes:AddNull("effective").
  oRes:Add("tenants", oList).
  poResult = oRes.
end procedure.

/* { db, tenant } -> { effective }  (requires a super-tenant user) */
procedure setTenant:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.
  define variable cDb  as character  no-undo.
  define variable oRes as JsonObject no-undo.
  cDb = pChar(poParams, "db", "").
  if not is-db-multi-tenant(cDb) then undo, throw new Progress.Lang.AppError(substitute("Database '&1' is not multi-tenant", cDb), 0).
  set-effective-tenant(pChar(poParams, "tenant", ""), cDb).
  oRes = new JsonObject().
  oRes:Add("effective", get-effective-tenant-name(cDb)).
  poResult = oRes.
end procedure.

/* Returns its parameters (protocol / codepage tests) */
procedure echo:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.
  poResult = poParams.
end procedure.

/* Raises an ABL error on purpose (used by the tests) */
procedure fail:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.
  define variable i as integer no-undo.
  i = integer(pChar(poParams, "value", "not-a-number")).
end procedure.
