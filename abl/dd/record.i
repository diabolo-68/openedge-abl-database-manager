/*------------------------------------------------------------------------
  record.i — conversions between buffer fields and JSON values.
  Raw JSON values: character → string, integer/int64/decimal → number,
  logical → boolean, date → "yyyy-mm-dd", datetime(-tz) → ISO 8601,
  unknown → null, LOBs → null (not transferred).
------------------------------------------------------------------------*/

/* Appends the raw value of a field (element) to a JsonArray */
procedure addRaw:
  define input parameter poArr   as JsonArray no-undo.
  define input parameter phField as handle    no-undo.
  define input parameter piExt   as integer   no-undo.

  if phField:data-type = "blob" or phField:data-type = "clob" then do:
    poArr:AddNull().
    return.
  end.
  if phField:buffer-value(piExt) = ? then do:
    poArr:AddNull().
    return.
  end.
  case phField:data-type:
    when "character" or when "longchar" then poArr:Add(string(phField:buffer-value(piExt))).
    when "integer" then poArr:Add(integer(phField:buffer-value(piExt))).
    when "int64" then poArr:Add(int64(phField:buffer-value(piExt))).
    when "decimal" then poArr:Add(decimal(phField:buffer-value(piExt))).
    when "logical" then poArr:Add(logical(phField:buffer-value(piExt))).
    when "date" then poArr:Add(iso-date(date(phField:buffer-value(piExt)))).
    when "datetime" then poArr:Add(iso-date(datetime(phField:buffer-value(piExt)))).
    when "datetime-tz" then poArr:Add(iso-date(datetime-tz(phField:buffer-value(piExt)))).
    otherwise poArr:Add(string(phField:buffer-value(piExt))).
  end case.
end procedure.

/* All fields of a record: { field: value | [extent values] } */
function recordValues returns JsonObject (phBuffer as handle):
  define variable oVals  as JsonObject no-undo.
  define variable oArr   as JsonArray  no-undo.
  define variable oOne   as JsonArray  no-undo.
  define variable hField as handle     no-undo.
  define variable i      as integer    no-undo.
  define variable j      as integer    no-undo.

  oVals = new JsonObject().
  do i = 1 to phBuffer:num-fields:
    hField = phBuffer:buffer-field(i).
    if hField:extent > 0 then do:
      oArr = new JsonArray().
      do j = 1 to hField:extent:
        run addRaw(oArr, hField, j).
      end.
      oVals:Add(hField:name, oArr).
    end.
    else do:
      oOne = new JsonArray().
      run addRaw(oOne, hField, 0).
      if oOne:IsNull(1) then oVals:AddNull(hField:name).
      else case oOne:GetType(1):
        when 1 then oVals:Add(hField:name, oOne:GetCharacter(1)).
        when 2 then oVals:AddNumber(hField:name, string(oOne:GetJsonText(1))).
        when 3 then oVals:Add(hField:name, oOne:GetLogical(1)).
      end case.
    end.
  end.
  return oVals.
end function.

/* "yyyy-mm-dd[Thh:mm:ss[.fff]][(+|-)hh:mm|Z]" helpers */
function isoDate returns date (pcIso as character):
  if length(pcIso) < 10 then
    undo, throw new Progress.Lang.AppError(substitute("'&1' is not an ISO date (yyyy-mm-dd)", pcIso), 0).
  return date(integer(substring(pcIso, 6, 2)), integer(substring(pcIso, 9, 2)), integer(substring(pcIso, 1, 4))).
end function.

function isoTime returns integer (pcIso as character):
  define variable cTime as character no-undo.
  define variable iMs   as integer   no-undo.
  if length(pcIso) <= 10 then return 0.
  cTime = substring(pcIso, 12).
  iMs = (integer(substring(cTime, 1, 2)) * 3600 + integer(substring(cTime, 4, 2)) * 60 + (if length(cTime) >= 8 then integer(substring(cTime, 7, 2)) else 0)) * 1000.
  if length(cTime) >= 12 and substring(cTime, 9, 1) = "." then iMs = iMs + integer(substring(cTime, 10, 3)).
  return iMs.
end function.

function isoOffset returns integer (pcIso as character):
  define variable cTz as character no-undo.
  define variable i   as integer   no-undo.
  if length(pcIso) <= 19 then return timezone.
  if pcIso matches "*Z" then return 0.
  i = max(r-index(pcIso, "+"), r-index(pcIso, "-")).
  if i <= 10 then return timezone.
  cTz = substring(pcIso, i).
  return (if cTz begins "-" then -1 else 1) * (integer(substring(cTz, 2, 2)) * 60 + integer(substring(cTz, 5, 2))).
end function.

/* JSON numbers as text always use "." — independent of -E / -numdec / SESSION:NUMERIC-FORMAT */
function decimalFromText returns decimal (pcText as character):
  if session:numeric-decimal-point <> "." then
    pcText = replace(pcText, ".", session:numeric-decimal-point).
  return decimal(pcText).
end function.

/* Assigns element piIdx of a JsonArray to a field (element piExt) with type conversion */
procedure assignFromJson:
  define input parameter phField as handle    no-undo.
  define input parameter piExt   as integer   no-undo.
  define input parameter poArr   as JsonArray no-undo.
  define input parameter piIdx   as integer   no-undo.

  define variable cText as character no-undo.
  define variable iType as integer   no-undo.

  if phField:data-type = "blob" or phField:data-type = "clob" or phField:data-type = "raw" then
    undo, throw new Progress.Lang.AppError(substitute("Field &1 (&2) cannot be edited here", phField:name, phField:data-type), 0).

  if poArr:IsNull(piIdx) then do:
    phField:buffer-value(piExt) = ?.
    return.
  end.
  iType = poArr:GetType(piIdx).
  cText = (if iType = 1 then poArr:GetCharacter(piIdx) else poArr:GetJsonText(piIdx)).

  case phField:data-type:
    when "character" then phField:buffer-value(piExt) = cText.
    when "integer" or when "int64" or when "recid" then
      phField:buffer-value(piExt) = (if iType = 2 then int64(poArr:GetDecimal(piIdx)) else int64(cText)).
    when "decimal" then
      phField:buffer-value(piExt) = (if iType = 2 then poArr:GetDecimal(piIdx) else decimalFromText(cText)).
    when "logical" then do:
      if iType = 3 then phField:buffer-value(piExt) = poArr:GetLogical(piIdx).
      else if lookup(cText, "yes,true,y,1") > 0 then phField:buffer-value(piExt) = true.
      else if lookup(cText, "no,false,n,0") > 0 then phField:buffer-value(piExt) = false.
      else if cText = "?" then phField:buffer-value(piExt) = ?.
      else undo, throw new Progress.Lang.AppError(substitute("'&1' is not a logical value for &2", cText, phField:name), 0).
    end.
    when "date" then phField:buffer-value(piExt) = (if cText = "" then ? else isoDate(cText)).
    when "datetime" then phField:buffer-value(piExt) = (if cText = "" then ? else datetime(isoDate(cText), isoTime(cText))).
    when "datetime-tz" then phField:buffer-value(piExt) = (if cText = "" then ? else datetime-tz(isoDate(cText), isoTime(cText), isoOffset(cText))).
    otherwise phField:buffer-value(piExt) = cText.
  end case.
end procedure.

/* Value of key pcKey of a JsonObject as a one element JsonArray (or the array itself for extents) */
function valueArray returns JsonArray (poObj as JsonObject, pcKey as character):
  define variable oArr as JsonArray no-undo.
  if poObj:GetType(pcKey) = 5 then return poObj:GetJsonArray(pcKey).
  oArr = new JsonArray().
  case poObj:GetType(pcKey):
    when 1 then oArr:Add(poObj:GetCharacter(pcKey)).
    when 2 then oArr:AddNumber(string(poObj:GetJsonText(pcKey))).
    when 3 then oArr:Add(poObj:GetLogical(pcKey)).
    otherwise oArr:AddNull().
  end case.
  return oArr.
end function.
