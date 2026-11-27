/* Adds abl/ (the backend sources) to PROPATH and runs ABLUnit with -param unchanged */
define variable cDir as character no-undo.
cDir = replace(this-procedure:file-name, "~\", "/").
cDir = substring(cDir, 1, r-index(cDir, "/") - 1).        /* test/abl */
cDir = substring(cDir, 1, r-index(cDir, "/") - 1).        /* test */
cDir = substring(cDir, 1, r-index(cDir, "/") - 1) + "/abl". /* repo/abl */
propath = cDir + "," + propath.
run ABLUnitCore.p.
