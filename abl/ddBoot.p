/*------------------------------------------------------------------------
  ddBoot.p — entry point of the backend. It has no includes, so it can
  add its own folder to PROPATH before ddServer.p (and its includes) is
  compiled on the fly.
------------------------------------------------------------------------*/
define variable cDir as character no-undo.
cDir = replace(this-procedure:file-name, "~\", "/").
cDir = substring(cDir, 1, r-index(cDir, "/") - 1).
propath = cDir + "," + propath.
run value(cDir + "/ddServer.p").
quit.
