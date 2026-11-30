/* README screenshot of the User activity page: the users alice, bob and carol (password x) */
define variable i as integer no-undo.
do i = 1 to 3 transaction:
  create _User.
  assign
    _User._Userid    = entry(i, "alice,bob,carol")
    _User._Password  = encode("x")
    _User._User-Name = entry(i, "Alice,Bob,Carol").
end.
