/* README screenshot of the User activity page: a client that reads tables, writes or holds locks.
   -param "table,table|rounds|mode", mode: read, write (creates, deletes, updates) or lock (keeps a transaction open) */
define variable cTables as character no-undo.
define variable iRounds as integer   no-undo.
define variable cMode   as character no-undo.
define variable i       as integer   no-undo.
define variable j       as integer   no-undo.
define variable hBuf    as handle    no-undo.
define variable hQuery  as handle    no-undo.

assign
  cTables = entry(1, session:parameter, "|")
  iRounds = integer(entry(2, session:parameter, "|"))
  cMode   = entry(3, session:parameter, "|").
do i = 1 to iRounds:
  do j = 1 to num-entries(cTables):
    create buffer hBuf for table entry(j, cTables).
    create query hQuery.
    hQuery:set-buffers(hBuf).
    hQuery:query-prepare("for each " + entry(j, cTables) + " no-lock").
    hQuery:query-open().
    repeat:
      hQuery:get-next().
      if hQuery:query-off-end then leave.
    end.
    delete object hQuery.
    delete object hBuf.
  end.
end.
if cMode = "write" then do i = 1 to 300 transaction:
  create Feedback.
  assign Feedback.Contact = "screenshot " + string(i) Feedback.Comments = "x".
end.
if cMode = "write" then for each Feedback exclusive-lock where Feedback.Contact begins "screenshot " transaction:
  i = i + 1.
  if i mod 3 = 0 then delete Feedback.
end.
if cMode = "write" or cMode = "lock" then
  for each Item exclusive-lock where Item.ItemNum < 40 transaction:
    Item.ItemName = Item.ItemName + "".
    Item.Weight = Item.Weight + 0.
    Item.CatDescription = Item.CatDescription + " ".
  end.
if cMode = "lock" then do transaction:
  for each Customer exclusive-lock where Customer.CustNum < 3020:
    Customer.Comments = "busy".
  end.
  pause 900 no-message.
end.
else pause 900 no-message.
