' YANZI OUTDOOR resident supervisor (double-click or startup folder).
' IMPORTANT: keep this file PURE ASCII. Chinese characters in a .vbs saved as
' UTF-8 are misread by wscript (GBK codepage) and break every path (80070003).
' All project paths are derived at runtime from this script's own location.
'
' What it does, every 8 seconds:
'   - site :3000 down  -> start node.exe index.js   (hidden)
'   - proxy :8899 down -> start python.exe proxy.py (hidden)
'   - first time site is up -> open browser
' Every action is appended to yanzi-guard.log in this folder.
' Stop the supervisor: kill wscript.exe in Task Manager.

Option Explicit

Dim ws, fso
Dim AGENT_DIR, SERVER_DIR, NODE_EXE, PY_EXE, NODE_SCRIPT, PROXY_SCRIPT
Dim opened

Set ws = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

AGENT_DIR = fso.GetFile(WScript.ScriptFullName).ParentFolder.Path
SERVER_DIR = fso.GetAbsolutePathName(AGENT_DIR & "\..\server")

' Runtime resolution: never hardcode a single versioned path. WorkBuddy upgrades
' wipe old version folders (22.22.2-3 vanished -> 80070002 popup every 8s).
' Try candidates in order; if none exists, log it and skip instead of popping.
Function FirstExisting(paths)
  Dim p
  FirstExisting = ""
  For Each p In paths
    If fso.FileExists(p) Then
      FirstExisting = p
      Exit Function
    End If
  Next
End Function

NODE_EXE = FirstExisting(Array( _
  "C:\Users\34430\.workbuddy\binaries\node\versions\22.22.2-6\node.exe", _
  "D:\node\node.exe"))
PY_EXE = FirstExisting(Array( _
  "C:\Users\34430\.workbuddy\binaries\python\versions\3.13.12\python.exe"))
NODE_SCRIPT = SERVER_DIR & "\index.js"
PROXY_SCRIPT = AGENT_DIR & "\proxy.py"

opened = False

Do
  If Not SiteUp("http://localhost:3000/") Then LaunchNode
  If Not SiteUp("http://localhost:8899/health") Then LaunchProxy
  If (Not opened) And SiteUp("http://localhost:3000/") Then
    opened = True
    LogLine "site ready, open browser"
    ws.Run "http://localhost:3000/", 1, False
  End If
  WScript.Sleep 8000
Loop

Sub LaunchNode
  If NODE_EXE = "" Then LogLine "node.exe not found anywhere - skip launch": Exit Sub
  If Not fso.FileExists(NODE_SCRIPT) Then LogLine "server index.js missing - skip launch": Exit Sub
  LogLine "launch node (:3000)"
  ws.Run """" & NODE_EXE & """ """ & NODE_SCRIPT & """", 0, False
End Sub

Sub LaunchProxy
  If PY_EXE = "" Then LogLine "python.exe not found anywhere - skip launch": Exit Sub
  If Not fso.FileExists(PROXY_SCRIPT) Then LogLine "proxy.py missing - skip launch": Exit Sub
  LogLine "launch proxy (:8899)"
  ws.Run """" & PY_EXE & """ """ & PROXY_SCRIPT & """", 0, False
End Sub

Function SiteUp(url)
  On Error Resume Next
  Dim http, ok
  ok = False
  Set http = CreateObject("MSXML2.XMLHTTP")
  If Err.Number = 0 Then
    http.open "GET", url, False
    http.send
    If Err.Number = 0 Then
      If http.status = 200 Then ok = True
    End If
  End If
  Set http = Nothing
  SiteUp = ok
  On Error Goto 0
End Function

Sub LogLine(s)
  On Error Resume Next
  Dim ts
  Set ts = fso.OpenTextFile(AGENT_DIR & "\yanzi-guard.log", 8, True)
  ts.WriteLine "[" & Now & "] " & s
  ts.Close
  Set ts = Nothing
  On Error Goto 0
End Sub
