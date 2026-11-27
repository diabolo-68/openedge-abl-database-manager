/* Compiles every .p under the folder given in -param and prints errors as JSON lines */
define variable cDir  as character no-undo.
define variable cFile as character no-undo.
define variable cFull as character no-undo.
define variable cAttr as character no-undo.
define variable i     as integer   no-undo.

procedure compileDir:
  define input parameter pcDir as character no-undo.
  define variable cName as character no-undo.
  define variable cPath as character no-undo.
  define variable cType as character no-undo.
  input from os-dir(pcDir).
  repeat:
    import cName cPath cType.
    if cName begins "." then next.
    if cType matches "*D*" then run compileDir(cPath).
    else if cName matches "*~~.p" then do:
      compile value(cPath) save = false no-error.
      if compiler:error then do i = 1 to compiler:num-messages:
        put unformatted substitute("ERROR &1:&2 &3", cPath, compiler:get-row(i), compiler:get-message(i)) skip.
      end.
      else put unformatted "OK " cPath skip.
    end.
  end.
  input close.
end procedure.

propath = session:parameter + "," + propath.
run compileDir(session:parameter).
quit.
