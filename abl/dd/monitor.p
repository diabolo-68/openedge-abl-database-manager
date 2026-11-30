/*------------------------------------------------------------------------
  dd/monitor.p — PROMON-like statistics from the virtual system tables.

  sample { db, sections: "summary,users,locks,transactions,areas,tables,userActivity,params", maxRows,
           drillUsers: "usr,usr", drillTable: num, snapshots: logical }
    -> { time, counters:{...}, status:{...}, users:[...], locks:[...], transactions:[...], areas:[...], params:[...],
         tables:[{num,name,reads,creates,updates,deletes}], tableRange:{base,size,userTables,highest,untrackedCount,untracked},
         userActivity:[{usr,name,type,clientType,ip,device,pid,loginTime,userMisc,self,reads,creates,updates,deletes,
                        dbAccess,dbReads,dbWrites,locks?,transaction?}], userTables?:[{usr,num,name,reads,creates,updates,deletes}] }

  Counters are cumulative (the extension computes rates per second). A
  section whose VST does not exist (DataServers, old versions) is omitted.
------------------------------------------------------------------------*/
block-level on error undo, throw.

{dd/json.i}

/* Opens a dynamic FOR EACH on a VST, ? when the VST does not exist */
function openVst returns handle (pcDb as character, pcVst as character, pcWhere as character):
  define variable hBuf   as handle no-undo.
  define variable hQuery as handle no-undo.
  create buffer hBuf for table pcDb + "." + pcVst no-error.
  if not valid-handle(hBuf) then return ?.
  create query hQuery.
  hQuery:set-buffers(hBuf).
  hQuery:query-prepare(substitute("for each &1 no-lock &2", pcVst, pcWhere)).
  hQuery:query-open().
  return hQuery.
  catch e as Progress.Lang.Error:
    /* the caller never gets the handles: release them before passing the error on */
    if valid-handle(hQuery) then delete object hQuery.
    if valid-handle(hBuf) then delete object hBuf.
    undo, throw e.
  end catch.
end function.

procedure closeVst:
  define input parameter phQuery as handle no-undo.
  define variable hBuf as handle no-undo.
  if not valid-handle(phQuery) then return.
  hBuf = phQuery:get-buffer-handle(1).
  delete object phQuery.
  if valid-handle(hBuf) then delete object hBuf.
end procedure.

/* Value of a field as JSON (number / string / null), the field may not exist */
procedure addField:
  define input parameter poObj   as JsonObject no-undo.
  define input parameter pcKey   as character  no-undo.
  define input parameter phBuf   as handle     no-undo.
  define input parameter pcField as character  no-undo.

  define variable hFld as handle no-undo.
  hFld = phBuf:buffer-field(pcField) no-error.
  if not valid-handle(hFld) or hFld:buffer-value = ? then do:
    poObj:AddNull(pcKey).
    return.
  end.
  case hFld:data-type:
    when "integer" or when "int64" or when "decimal" then poObj:Add(pcKey, decimal(hFld:buffer-value)).
    when "logical" then poObj:Add(pcKey, logical(hFld:buffer-value)).
    otherwise poObj:Add(pcKey, trim(string(hFld:buffer-value))).
  end case.
end procedure.

/* First record of a VST: key=field pairs into poObj */
procedure firstRecord:
  define input parameter pcDb   as character  no-undo.
  define input parameter pcVst  as character  no-undo.
  define input parameter pcMap  as character  no-undo. /* key=field,key=field */
  define input parameter poObj  as JsonObject no-undo.

  define variable hQuery as handle  no-undo.
  define variable i      as integer no-undo.
  hQuery = openVst(pcDb, pcVst, "").
  if not valid-handle(hQuery) then return.
  hQuery:get-first().
  if not hQuery:query-off-end then do i = 1 to num-entries(pcMap):
    run addField(poObj, entry(1, entry(i, pcMap), "="), hQuery:get-buffer-handle(1), entry(2, entry(i, pcMap), "=")).
  end.
  finally:
    run closeVst(hQuery).
  end finally.
end procedure.

/* Rows of a VST: one JsonObject per record with the mapped fields */
function rows returns JsonArray (pcDb as character, pcVst as character, pcWhere as character, pcMap as character, piMax as integer):
  define variable hQuery as handle     no-undo.
  define variable oList  as JsonArray  no-undo.
  define variable oRow   as JsonObject no-undo.
  define variable i      as integer    no-undo.
  define variable n      as integer    no-undo.
  hQuery = openVst(pcDb, pcVst, pcWhere).
  if not valid-handle(hQuery) then return ?.
  oList = new JsonArray().
  hQuery:get-first().
  do while not hQuery:query-off-end and n < piMax:
    oRow = new JsonObject().
    do i = 1 to num-entries(pcMap):
      run addField(oRow, entry(1, entry(i, pcMap), "="), hQuery:get-buffer-handle(1), entry(2, entry(i, pcMap), "=")).
    end.
    oList:Add(oRow).
    n = n + 1.
    hQuery:get-next().
  end.
  return oList.
  finally:
    /* also when a STOP-AFTER timeout or an error interrupts the scan */
    run closeVst(hQuery).
  end finally.
end function.

/* Number of records of a VST (no JSON built just to count them) */
function countRows returns integer (pcDb as character, pcVst as character, pcWhere as character):
  define variable hQuery as handle  no-undo.
  define variable n      as integer no-undo.
  hQuery = openVst(pcDb, pcVst, pcWhere).
  if not valid-handle(hQuery) then return ?.
  hQuery:get-first().
  do while not hQuery:query-off-end:
    n = n + 1.
    hQuery:get-next().
  end.
  return n.
  finally:
    run closeVst(hQuery).
  end finally.
end function.

function hasVariableExtent returns logical (pcDb as character, piArea as integer):
  define variable hBuf as handle  no-undo.
  define variable lVar as logical no-undo.
  create buffer hBuf for table pcDb + "._AreaExtent" no-error.
  if not valid-handle(hBuf) then return false.
  hBuf:find-first(substitute("where _AreaExtent._Area-number = &1 and _AreaExtent._Extent-size = 0", piArea), no-lock) no-error.
  lVar = hBuf:available.
  delete object hBuf.
  return lVar.
end function.

/* Table names of the lock rows, cached for one sample (many locks are on the same few tables) */
define temp-table ttTableName no-undo
  field iNum  as integer
  field cName as character
  index ix is primary unique iNum.

function tableName returns character (pcDb as character, piNum as integer):
  define variable hFile as handle no-undo.
  find ttTableName where ttTableName.iNum = piNum no-error.
  if available ttTableName then return ttTableName.cName.
  create buffer hFile for table pcDb + "._File".
  hFile:find-first(substitute("where _File._File-Number = &1", piNum), no-lock) no-error.
  create ttTableName.
  assign
    ttTableName.iNum  = piNum
    ttTableName.cName = (if hFile:available then hFile::_File-Name else string(piNum)).
  return ttTableName.cName.
  finally:
    if valid-handle(hFile) then delete object hFile.
  end finally.
end function.

/* Integer value of a startup parameter (_DbParams), ? when unknown */
function startupParam returns integer (pcDb as character, pcName as character):
  define variable oList as JsonArray no-undo.
  define variable iVal  as integer   no-undo initial ?.
  oList = rows(pcDb, "_DbParams", substitute("where _DbParams._DbParams-Name = '&1'", pcName), "value=_DbParams-Value", 1).
  if valid-object(oList) and oList:Length > 0 and not oList:GetJsonObject(1):IsNull("value") then
    iVal = integer(replace(oList:GetJsonObject(1):GetCharacter("value"), ",", "")) no-error.
  return iVal.
end function.

/* Record activity per table since the database started (_TableStat), and which user tables it covers.
   _TableStat only has the tables -basetable .. -basetable + -tablerangesize - 1. */
procedure tableActivity:
  define input parameter pcDb  as character  no-undo.
  define input parameter poRes as JsonObject no-undo.

  define variable hQuery as handle     no-undo.
  define variable hBuf   as handle     no-undo.
  define variable oList  as JsonArray  no-undo.
  define variable oRow   as JsonObject no-undo.
  define variable iBase  as integer    no-undo.
  define variable iSize  as integer    no-undo.
  define variable iNum   as integer    no-undo.

  hQuery = openVst(pcDb, "_TableStat", "").
  if not valid-handle(hQuery) then return.
  oList = new JsonArray().
  hBuf = hQuery:get-buffer-handle(1).
  hQuery:get-first().
  do while not hQuery:query-off-end:
    iNum = hBuf::_TableStat-Id.
    /* the range can be larger than the schema: ids without a table are left out */
    if iNum > 0 and tableName(pcDb, iNum) <> string(iNum) then do:
      oRow = new JsonObject().
      oRow:Add("num", iNum).
      oRow:Add("name", tableName(pcDb, iNum)).
      run addField(oRow, "reads", hBuf, "_TableStat-Read").
      run addField(oRow, "creates", hBuf, "_TableStat-Create").
      run addField(oRow, "updates", hBuf, "_TableStat-Update").
      run addField(oRow, "deletes", hBuf, "_TableStat-Delete").
      oList:Add(oRow).
    end.
    hQuery:get-next().
  end.
  poRes:Add("tables", oList).
  run tableRange(pcDb, poRes, output iBase, output iSize).
  finally:
    run closeVst(hQuery).
  end finally.
end procedure.

/* Which user tables _TableStat / _UserTableStat cover (-basetable, -tablerangesize): tableRange in poRes */
procedure tableRange:
  define input  parameter pcDb  as character  no-undo.
  define input  parameter poRes as JsonObject no-undo.
  define output parameter piBase as integer   no-undo.
  define output parameter piSize as integer   no-undo.

  define variable hFile  as handle     no-undo.
  define variable hFQ    as handle     no-undo.
  define variable oRange as JsonObject no-undo.
  define variable oOut   as JsonArray  no-undo.
  define variable iNum   as integer    no-undo.
  define variable iHigh  as integer    no-undo.
  define variable iUser  as integer    no-undo.
  define variable iOut   as integer    no-undo.

  if poRes:Has("tableRange") then do:
    oRange = poRes:GetJsonObject("tableRange").
    assign piBase = integer(oRange:GetDecimal("base")) piSize = integer(oRange:GetDecimal("size")).
    return.
  end.
  assign
    piBase = startupParam(pcDb, "-basetable")
    piSize = startupParam(pcDb, "-tablerangesize").
  if piBase = ? then piBase = 1.
  if piSize = ? then piSize = 50.
  oOut = new JsonArray().
  create buffer hFile for table pcDb + "._File".
  create query hFQ.
  hFQ:set-buffers(hFile).
  hFQ:query-prepare("for each _File no-lock where _File._File-Number > 0 and _File._File-Number < 32768").
  hFQ:query-open().
  hFQ:get-first().
  do while not hFQ:query-off-end:
    assign
      iUser = iUser + 1
      iNum  = hFile::_File-Number
      iHigh = max(iHigh, iNum).
    if iNum < piBase or iNum >= piBase + piSize then do:
      iOut = iOut + 1.
      if oOut:Length < 100 then oOut:Add(string(hFile::_File-Name)).
    end.
    hFQ:get-next().
  end.
  oRange = new JsonObject().
  oRange:Add("base", piBase).
  oRange:Add("size", piSize).
  oRange:Add("userTables", iUser).
  oRange:Add("highest", iHigh).
  oRange:Add("untrackedCount", iOut).
  oRange:Add("untracked", oOut).
  poRes:Add("tableRange", oRange).
  finally:
    if valid-handle(hFQ) then delete object hFQ.
    if valid-handle(hFile) then delete object hFile.
  end finally.
end procedure.

/* Activity per client connection since it connected: record reads / creates / updates / deletes (_UserTableStat
   summed over the tables), database accesses and disk reads / writes (_UserIO), and with plSnapshots the locks held
   and the oldest open transaction. Brokers, servers and helper processes are left out (only SELF and REMC).
   _UserTableStat has one row per user slot and tracked table (Id = usr * -tablerangesize + table - -basetable + 1):
   the rows of each connection are read by Id range, so the cost depends on the connections, not on -n.
   Drill-down (userTables): the tables of the connections in pcDrillUsers, or the connections of table piDrillTable. */
define temp-table ttConn no-undo
  field iUsr as integer
  field iPos as integer
  index ix is primary unique iUsr.

procedure userActivity:
  define input parameter pcDb         as character  no-undo.
  define input parameter poRes        as JsonObject no-undo.
  define input parameter pcDrillUsers as character  no-undo.
  define input parameter piDrillTable as integer    no-undo.
  define input parameter plSnapshots  as logical    no-undo.
  define input parameter piMax        as integer    no-undo.

  define variable hQuery as handle     no-undo.
  define variable hBuf   as handle     no-undo.
  define variable hFld   as handle     no-undo.
  define variable oList  as JsonArray  no-undo.
  define variable oRow   as JsonObject no-undo.
  define variable oDrill as JsonArray  no-undo.
  define variable oT     as JsonObject no-undo.
  define variable iBase  as integer    no-undo.
  define variable iSize  as integer    no-undo.
  define variable iMe    as integer    no-undo initial ?.
  define variable iUsr   as integer    no-undo.
  define variable iNum   as integer    no-undo.
  define variable iTry   as integer    no-undo.
  define variable iRows  as integer    no-undo.
  define variable i      as integer    no-undo.
  define variable j      as integer    no-undo.
  define variable iLocks as integer    no-undo.
  define variable dR     as decimal    no-undo.
  define variable dC     as decimal    no-undo.
  define variable dU     as decimal    no-undo.
  define variable dD     as decimal    no-undo.
  define variable lDrill as logical    no-undo.

  empty temp-table ttConn.
  oList = rows(pcDb, "_MyConnection", "", "usr=_MyConn-UserId", 1).
  if valid-object(oList) and oList:Length > 0 and not oList:GetJsonObject(1):IsNull("usr") then iMe = integer(oList:GetJsonObject(1):GetDecimal("usr")).
  oList = rows(pcDb, "_Connect", "where _Connect._Connect-Usr <> ? and (_Connect._Connect-Type = ~"SELF~" or _Connect._Connect-Type = ~"REMC~")",
    "usr=_Connect-Usr,name=_Connect-Name,type=_Connect-Type,clientType=_Connect-ClientType,ip=_Connect-IPAddress,device=_Connect-Device," +
    "pid=_Connect-Pid,loginTime=_Connect-Time,userMisc=_Connect-UserMisc", piMax).
  if not valid-object(oList) then return.
  run tableRange(pcDb, poRes, output iBase, output iSize).
  oDrill = new JsonArray().

  do i = 1 to oList:Length:
    oRow = oList:GetJsonObject(i).
    iUsr = integer(oRow:GetDecimal("usr")).
    create ttConn.
    assign ttConn.iUsr = iUsr ttConn.iPos = i.
    oRow:Add("self", iUsr = iMe).
    assign
      lDrill = lookup(string(iUsr), pcDrillUsers) > 0
      dR = 0 dC = 0 dU = 0 dD = 0 iRows = 0.
    /* by Id range first; with any other layout (another version) by connection number */
    do iTry = 1 to 2:
      hQuery = openVst(pcDb, "_UserTableStat",
        if iTry = 1
        then substitute("where _UserTableStat._UserTableStat-Id >= &1 and _UserTableStat._UserTableStat-Id <= &2 and _UserTableStat._UserTableStat-Conn = &3",
                        iUsr * iSize + 1, iUsr * iSize + iSize, iUsr)
        else substitute("where _UserTableStat._UserTableStat-Conn = &1", iUsr)).
      if not valid-handle(hQuery) then leave.
      hBuf = hQuery:get-buffer-handle(1).
      hQuery:get-first().
      do while not hQuery:query-off-end:
        assign
          iRows = iRows + 1
          iNum  = hBuf::_UserTableStat-Num
          dR = dR + hBuf::_UserTableStat-read
          dC = dC + hBuf::_UserTableStat-create
          dU = dU + hBuf::_UserTableStat-update
          dD = dD + hBuf::_UserTableStat-delete.
        if (lDrill or (piDrillTable > 0 and iNum = piDrillTable))
          and hBuf::_UserTableStat-read + hBuf::_UserTableStat-create + hBuf::_UserTableStat-update + hBuf::_UserTableStat-delete > 0
          and tableName(pcDb, iNum) <> string(iNum) then do:
          oT = new JsonObject().
          oT:Add("usr", iUsr).
          oT:Add("num", iNum).
          oT:Add("name", tableName(pcDb, iNum)).
          oT:Add("reads", decimal(hBuf::_UserTableStat-read)).
          oT:Add("creates", decimal(hBuf::_UserTableStat-create)).
          oT:Add("updates", decimal(hBuf::_UserTableStat-update)).
          oT:Add("deletes", decimal(hBuf::_UserTableStat-delete)).
          oDrill:Add(oT).
        end.
        hQuery:get-next().
      end.
      run closeVst(hQuery).
      hQuery = ?.
      if iRows > 0 then leave.
    end.
    oRow:Add("reads", dR).
    oRow:Add("creates", dC).
    oRow:Add("updates", dU).
    oRow:Add("deletes", dD).
  end.

  /* logical and physical I/O (one row per user slot) */
  hQuery = openVst(pcDb, "_UserIO", "where _UserIO._UserIO-Usr <> ?").
  if valid-handle(hQuery) then do:
    hBuf = hQuery:get-buffer-handle(1).
    hQuery:get-first().
    do while not hQuery:query-off-end:
      find ttConn where ttConn.iUsr = hBuf::_UserIO-Usr no-error.
      if available ttConn then do:
        oRow = oList:GetJsonObject(ttConn.iPos).
        run addField(oRow, "dbAccess", hBuf, "_UserIO-DbAccess").
        run addField(oRow, "dbReads", hBuf, "_UserIO-DbRead").
        run addField(oRow, "dbWrites", hBuf, "_UserIO-DbWrite").
      end.
      hQuery:get-next().
    end.
    run closeVst(hQuery).
    hQuery = ?.
  end.

  if plSnapshots then do:
    for each ttConn:
      oList:GetJsonObject(ttConn.iPos):Add("locks", 0).
    end.
    /* locks held now: _UserLock-Total (12.x), else the lock entries of _UserLock (at most 512) */
    hQuery = openVst(pcDb, "_UserLock", "where _UserLock._UserLock-Usr <> ?").
    if valid-handle(hQuery) then do:
      hBuf = hQuery:get-buffer-handle(1).
      hFld = hBuf:buffer-field("_UserLock-Total") no-error.
      hQuery:get-first().
      do while not hQuery:query-off-end:
        find ttConn where ttConn.iUsr = hBuf::_UserLock-Usr no-error.
        if available ttConn then do:
          if valid-handle(hFld) and hFld:buffer-value <> ? then iLocks = hFld:buffer-value.
          else do:
            iLocks = 0.
            do j = 1 to 512 while hBuf:buffer-field("_UserLock-Recid"):buffer-value(j) <> ?:
              iLocks = iLocks + 1.
            end.
          end.
          oList:GetJsonObject(ttConn.iPos):Set("locks", iLocks).
        end.
        hQuery:get-next().
      end.
      run closeVst(hQuery).
      hQuery = ?.
    end.
    /* oldest open transaction (seconds) */
    hQuery = openVst(pcDb, "_Trans", "where _Trans._Trans-Usrnum <> ?").
    if valid-handle(hQuery) then do:
      hBuf = hQuery:get-buffer-handle(1).
      hQuery:get-first().
      do while not hQuery:query-off-end:
        find ttConn where ttConn.iUsr = hBuf::_Trans-Usrnum no-error.
        if available ttConn and hBuf::_Trans-Duration <> ? then do:
          oRow = oList:GetJsonObject(ttConn.iPos).
          if not oRow:Has("transaction") then oRow:Add("transaction", integer(hBuf::_Trans-Duration)).
          else oRow:Set("transaction", max(integer(oRow:GetDecimal("transaction")), integer(hBuf::_Trans-Duration))).
        end.
        hQuery:get-next().
      end.
      run closeVst(hQuery).
      hQuery = ?.
    end.
  end.
  poRes:Add("userActivity", oList).
  if pcDrillUsers <> "" or piDrillTable > 0 then poRes:Add("userTables", oDrill).
  finally:
    /* also when an error or a STOP-AFTER timeout interrupts a scan */
    if valid-handle(hQuery) then run closeVst(hQuery).
  end finally.
end procedure.

procedure sample:
  define input  parameter poParams as JsonObject no-undo.
  define output parameter poResult as JsonConstruct no-undo.

  define variable cDb       as character  no-undo.
  define variable cSections as character  no-undo.
  define variable iMax      as integer    no-undo.
  define variable oRes      as JsonObject no-undo.
  define variable oCount    as JsonObject no-undo.
  define variable oStatus   as JsonObject no-undo.
  define variable oList     as JsonArray  no-undo.
  define variable oRow      as JsonObject no-undo.
  define variable i         as integer    no-undo.

  cDb = checkDb(pChar(poParams, "db", "")).
  empty temp-table ttTableName.
  cSections = pChar(poParams, "sections", "summary,users,transactions,areas").
  iMax = pInt(poParams, "maxRows", 500).
  oRes = new JsonObject().
  oRes:Add("time", iso-date(now)).
  oRes:Add("db", cDb).

  /* cumulative counters (rates are computed by the extension) */
  oCount = new JsonObject().
  run firstRecord(cDb, "_ActSummary",
    "commits=_Summary-Commits,undos=_Summary-Undos,recReads=_Summary-RecReads,recUpdates=_Summary-RecUpd,recCreates=_Summary-RecCreat," +
    "recDeletes=_Summary-RecDel,recLocks=_Summary-RecLock,recWaits=_Summary-RecWait,dbReads=_Summary-DbReads,dbWrites=_Summary-DbWrites," +
    "biReads=_Summary-BiReads,biWrites=_Summary-BiWrites,aiWrites=_Summary-AiWrites,checkpoints=_Summary-Chkpts,upTime=_Summary-UpTime", oCount).
  run firstRecord(cDb, "_ActBuffer", "logicalReads=_Buffer-LogicRds,logicalWrites=_Buffer-LogicWrts,osReads=_Buffer-OSRds,osWrites=_Buffer-OSWrts", oCount).
  run firstRecord(cDb, "_ActLock", "lockShareWaits=_Lock-ShrWait,lockExclWaits=_Lock-ExclWait,lockUpgWaits=_Lock-UpgWait,lockRecGetWaits=_Lock-RecGetWait", oCount).
  run firstRecord(cDb, "_ActBILog", "biBytesWritten=_BiLog-BytesWrtn,biBufferWaits=_BiLog-BBuffWaits", oCount).
  run firstRecord(cDb, "_ActAILog", "aiBytesWritten=_AiLog-BytesWritn", oCount).
  oRes:Add("counters", oCount).

  /* current state */
  oStatus = new JsonObject().
  run firstRecord(cDb, "_DbStatus",
    "startTime=_DbStatus-starttime,blockSize=_DbStatus-DbBlkSize,totalBlocks=_DbStatus-TotalBlks,emptyBlocks=_DbStatus-EmptyBlks," +
    "freeBlocks=_DbStatus-FreeBlks,hiWater=_DbStatus-HiWater,biSize=_DbStatus-BiSize,biClusterSize=_DbStatus-BiClSize," +
    "numLocks=_DbStatus-NumLocks,mostLocks=_DbStatus-MostLocks,codepage=_DbStatus-Codepage,lastTransaction=_DbStatus-LastTran", oStatus).
  run firstRecord(cDb, "_BuffStatus", "totalBuffers=_BfStatus-TotBufs,usedBuffers=_BfStatus-UsedBuffs,modifiedBuffers=_BfStatus-ModBuffs", oStatus).
  /* lock table size (-L) */
  oList = rows(cDb, "_DbParams", "where _DbParams._DbParams-Name = '-L'", "value=_DbParams-Value", 1).
  /* no-error on purpose: a -L value that is not a number is left out (the lock table gauge then has no maximum) */
  if valid-object(oList) and oList:Length > 0 and not oList:GetJsonObject(1):IsNull("value") then
    oStatus:Add("lockTableSize", decimal(replace(oList:GetJsonObject(1):GetCharacter("value"), ",", ""))) no-error.
  i = countRows(cDb, "_Connect", "where _Connect._Connect-Usr <> ?").
  if i <> ? then oStatus:Add("users", i).
  i = countRows(cDb, "_Trans", "where _Trans._Trans-Usrnum <> ?").
  if i <> ? then oStatus:Add("openTransactions", i).
  oRes:Add("status", oStatus).

  if lookup("users", cSections) > 0 then do:
    oList = rows(cDb, "_Connect", "where _Connect._Connect-Usr <> ?",
      "usr=_Connect-Usr,name=_Connect-Name,type=_Connect-Type,device=_Connect-Device,loginTime=_Connect-Time,pid=_Connect-Pid," +
      "clientType=_Connect-ClientType,ip=_Connect-IPAddress,wait=_Connect-Wait,transactions=_Connect-NumTrans", iMax).
    if valid-object(oList) then oRes:Add("users", oList).
  end.
  if lookup("transactions", cSections) > 0 then do:
    oList = rows(cDb, "_Trans", "where _Trans._Trans-Usrnum <> ?",
      "id=_Trans-Num,usr=_Trans-Usrnum,state=_Trans-State,startTime=_Trans-txtime,duration=_Trans-Duration", iMax).
    if valid-object(oList) then oRes:Add("transactions", oList).
  end.
  if lookup("locks", cSections) > 0 then do:
    oList = rows(cDb, "_Lock", "where _Lock._Lock-Usr <> ?",
      "usr=_Lock-Usr,name=_Lock-Name,table=_Lock-Table,recid=_Lock-RecId,type=_Lock-Type,flags=_Lock-Flags", iMax).
    if valid-object(oList) then do:
      do i = 1 to oList:Length:
        oRow = oList:GetJsonObject(i).
        if not oRow:IsNull("table") then oRow:Add("tableName", tableName(cDb, integer(oRow:GetDecimal("table")))).
      end.
      oRes:Add("locks", oList).
    end.
  end.
  if lookup("areas", cSections) > 0 then do:
    oList = rows(cDb, "_AreaStatus", "",
      "num=_AreaStatus-Areanum,name=_AreaStatus-Areaname,totalBlocks=_AreaStatus-Totblocks,hiWater=_AreaStatus-Hiwater," +
      "extents=_AreaStatus-Extents,freeBlocks=_AreaStatus-Freenum,type=_AreaStatus-Type", iMax).
    if valid-object(oList) then do:
      /* an area with a variable extent (_Extent-size = 0) grows: it is never "full" */
      do i = 1 to oList:Length:
        oRow = oList:GetJsonObject(i).
        oRow:Add("variable", hasVariableExtent(cDb, integer(oRow:GetDecimal("num")))).
      end.
      oRes:Add("areas", oList).
    end.
  end.
  if lookup("tables", cSections) > 0 then run tableActivity(cDb, oRes).
  if lookup("userActivity", cSections) > 0 then
    run userActivity(cDb, oRes, pChar(poParams, "drillUsers", ""), pInt(poParams, "drillTable", 0), pLog(poParams, "snapshots", false), iMax).
  if lookup("params", cSections) > 0 then do:
    oList = rows(cDb, "_DbParams", "", "name=_DbParams-Name,value=_DbParams-Value,description=_DbParams-Desc,isDefault=_DbParams-Is-Default", iMax).
    if valid-object(oList) then oRes:Add("params", oList).
  end.
  poResult = oRes.
end procedure.
