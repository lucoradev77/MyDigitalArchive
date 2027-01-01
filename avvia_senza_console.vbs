Option Explicit
Dim shell, fs, folder, pythonw, command
Set shell = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
folder = fs.GetParentFolderName(WScript.ScriptFullName)
pythonw = folder & "\.venv\Scripts\pythonw.exe"
If Not fs.FileExists(pythonw) Then
  MsgBox "Esegui prima avvia.bat per preparare MyDigitalArchive.", 48, "MyDigitalArchive"
  WScript.Quit 1
End If
shell.CurrentDirectory = folder
command = Chr(34) & pythonw & Chr(34) & " " & Chr(34) & folder & "\app.py" & Chr(34) & " --tray"
shell.Run command, 0, False
