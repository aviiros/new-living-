/* li-runner: starts a program inside a Windows Job Object that hard-caps CPU use, lowers its priority,
   and prints real CPU / memory numbers (one JSON line per second) to stdout.
   usage: li-runner <cpuPercent 5-100> <program> [args...]
   environment LI_LOG: optional file that receives the program's own messages.
   stdin commands (one per line): pause | resume | cap <percent> | quit. When stdin closes, the program is stopped.
   Wide-character version so that folders with Arabic (or any non-English) names work. */
#define _WIN32_WINNT 0x0601
#include <windows.h>
#include <psapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

typedef struct { DWORD ControlFlags; union { DWORD CpuRate; DWORD Weight; struct { WORD MinRate; WORD MaxRate; } d; } u; } CPURATE;
typedef LONG (NTAPI *NtProc)(HANDLE);
static HANDLE job, proc;
static NtProc suspendP, resumeP;
static int capNow = 100;

static void setcap(int pct) {
  CPURATE c; ZeroMemory(&c, sizeof c);
  if (pct < 5) pct = 5; if (pct > 100) pct = 100;
  capNow = pct;
  c.ControlFlags = 0x1 | 0x4; /* ENABLE | HARD_CAP */
  c.u.CpuRate = pct * 100;
  SetInformationJobObject(job, (JOBOBJECTINFOCLASS)15, &c, sizeof c);
}
static int is_cmd(const char *line, const char *w) { size_t n = strlen(w); return !strncmp(line, w, n) && (line[n] == 0 || line[n] == ' ' || line[n] == '\r' || line[n] == '\n'); }
/* Reads one line of at most size-1 characters. A longer line is read to its end and thrown away (its tail must never be taken for a new command). Returns 0 at end of input. */
static int readline(char *buf, int size, int *tooLong) {
  int n = 0, c; *tooLong = 0;
  while ((c = fgetc(stdin)) != EOF) {
    if (c == '\n') { buf[n] = 0; return 1; }
    if (n < size - 1) buf[n++] = (char)c; else *tooLong = 1;
  }
  buf[n] = 0; return n > 0;
}
static DWORD WINAPI reader(LPVOID p) {
  char line[128]; int big; (void)p;
  while (readline(line, sizeof line, &big)) {
    if (big) continue;
    if (is_cmd(line, "pause") && suspendP) suspendP(proc);
    else if (is_cmd(line, "resume") && resumeP) resumeP(proc);
    else if (!strncmp(line, "cap ", 4)) setcap(atoi(line + 4));
    else if (is_cmd(line, "quit")) break;
  }
  ExitProcess(0); /* closing the job kills the program */
  return 0;
}
#define CMDMAX 32768
/* returns 0 if the text does not fit (worst case every character takes two places, plus quotes and the end mark) */
static int quote(wchar_t *dst, const wchar_t *a) {
  size_t n = wcslen(dst); if (n + wcslen(a) * 2 + 4 >= CMDMAX) return 0; dst[n++] = L'"';
  for (const wchar_t *p = a; ; p++) {
    int bs = 0; while (*p == L'\\') { bs++; p++; }
    if (!*p) { for (int i = 0; i < bs * 2; i++) dst[n++] = L'\\'; break; }
    if (*p == L'"') { for (int i = 0; i < bs * 2 + 1; i++) dst[n++] = L'\\'; dst[n++] = L'"'; }
    else { for (int i = 0; i < bs; i++) dst[n++] = L'\\'; dst[n++] = *p; }
  }
  dst[n++] = L'"'; dst[n] = 0; return 1;
}
static int fail(const char *what, DWORD code) { printf("{\"error\":\"%s %lu\"}\n", what, (unsigned long)code); fflush(stdout); return 3; }
int wmain(int argc, wchar_t **argv) {
  if (argc < 3) return 2;
  int pct = _wtoi(argv[1]);
  static wchar_t cmd[CMDMAX]; cmd[0] = 0;
  for (int i = 2; i < argc; i++) {
    if (i > 2) { if (wcslen(cmd) + 2 >= CMDMAX) return fail("command too long", 0); wcscat(cmd, L" "); }
    if (!quote(cmd, argv[i])) return fail("command too long", 0);
  }
  HMODULE nt = GetModuleHandleA("ntdll.dll");
  suspendP = nt ? (NtProc)GetProcAddress(nt, "NtSuspendProcess") : NULL; resumeP = nt ? (NtProc)GetProcAddress(nt, "NtResumeProcess") : NULL;
  job = CreateJobObjectA(NULL, NULL);
  if (!job) return fail("jobcreate", GetLastError());
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION li; ZeroMemory(&li, sizeof li);
  li.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &li, sizeof li)) { DWORD e = GetLastError(); CloseHandle(job); return fail("joblimit", e); }
  setcap(pct);
  SECURITY_ATTRIBUTES sa = { sizeof sa, NULL, TRUE };
  wchar_t logp[2048]; DWORD ln = GetEnvironmentVariableW(L"LI_LOG", logp, 2048);
  HANDLE out = (ln > 0 && ln < 2048) ? CreateFileW(logp, FILE_APPEND_DATA, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_ALWAYS, 0, NULL) : INVALID_HANDLE_VALUE;
  if (out == INVALID_HANDLE_VALUE) out = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, NULL);
  HANDLE in = CreateFileW(L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa, OPEN_EXISTING, 0, NULL);
  if (out == INVALID_HANDLE_VALUE || in == INVALID_HANDLE_VALUE) { DWORD e = GetLastError(); if (out != INVALID_HANDLE_VALUE) CloseHandle(out); if (in != INVALID_HANDLE_VALUE) CloseHandle(in); CloseHandle(job); return fail("stdio", e); }
  /* the program gets exactly these two handles and nothing else (our own stdin/stdout pipes must not leak into it) */
  HANDLE keep[2] = { out, in };
  SIZE_T asz = 0; InitializeProcThreadAttributeList(NULL, 1, 0, &asz);
  LPPROC_THREAD_ATTRIBUTE_LIST al = (LPPROC_THREAD_ATTRIBUTE_LIST)HeapAlloc(GetProcessHeap(), 0, asz);
  if (!al || !InitializeProcThreadAttributeList(al, 1, 0, &asz) || !UpdateProcThreadAttribute(al, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, keep, sizeof keep, NULL, NULL)) { DWORD e = GetLastError(); if (al) HeapFree(GetProcessHeap(), 0, al); CloseHandle(out); CloseHandle(in); CloseHandle(job); return fail("attrlist", e); }
  STARTUPINFOEXW si; ZeroMemory(&si, sizeof si); si.StartupInfo.cb = sizeof si; si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  si.StartupInfo.hStdOutput = out; si.StartupInfo.hStdError = out; si.StartupInfo.hStdInput = in; si.lpAttributeList = al;
  PROCESS_INFORMATION pi; ZeroMemory(&pi, sizeof pi);
  BOOL made = CreateProcessW(NULL, cmd, NULL, NULL, TRUE, CREATE_SUSPENDED | CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS | EXTENDED_STARTUPINFO_PRESENT, NULL, NULL, &si.StartupInfo, &pi);
  DWORD cerr = GetLastError();
  DeleteProcThreadAttributeList(al); HeapFree(GetProcessHeap(), 0, al);
  CloseHandle(out); CloseHandle(in); /* the program has its own copies */
  if (!made) { CloseHandle(job); return fail("start", cerr); }
  proc = pi.hProcess;
  if (!AssignProcessToJobObject(job, proc)) { DWORD e = GetLastError(); TerminateProcess(proc, 1); CloseHandle(pi.hThread); CloseHandle(proc); CloseHandle(job); return fail("job", e); }
  ResumeThread(pi.hThread); CloseHandle(pi.hThread);
  SYSTEM_INFO sys; GetSystemInfo(&sys); int ncpu = sys.dwNumberOfProcessors;
  HANDLE rt = CreateThread(NULL, 0, reader, NULL, 0, NULL); if (rt) CloseHandle(rt);
  printf("{\"started\":1,\"ncpu\":%d,\"pid\":%lu}\n", ncpu, (unsigned long)pi.dwProcessId); fflush(stdout);
  ULONGLONG lastCpu = 0, lastT = GetTickCount64();
  for (;;) {
    DWORD w = WaitForSingleObject(proc, 1000);
    if (w == WAIT_OBJECT_0 || w == WAIT_FAILED) { DWORD code = 0; GetExitCodeProcess(proc, &code); printf("{\"exit\":%lu}\n", code); fflush(stdout); CloseHandle(proc); CloseHandle(job); return 0; }
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION ai; PROCESS_MEMORY_COUNTERS m;
    ZeroMemory(&ai, sizeof ai); ZeroMemory(&m, sizeof m);
    QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &ai, sizeof ai, NULL);
    GetProcessMemoryInfo(proc, &m, sizeof m);
    ULONGLONG cpu = ai.TotalUserTime.QuadPart + ai.TotalKernelTime.QuadPart, now = GetTickCount64();
    double pctNow = (now > lastT) ? ((double)(cpu - lastCpu) / 10000.0) / (double)(now - lastT) / ncpu * 100.0 : 0;
    lastCpu = cpu; lastT = now;
    printf("{\"cpu\":%.1f,\"ws\":%.0f,\"peak\":%.0f,\"cap\":%d}\n", pctNow, m.WorkingSetSize / 1048576.0, m.PeakWorkingSetSize / 1048576.0, capNow); fflush(stdout);
  }
}
