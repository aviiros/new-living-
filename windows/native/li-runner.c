/* li-runner: starts a program inside a Windows Job Object that hard-caps CPU use, lowers its priority,
   and prints real CPU / memory numbers (one JSON line per second) to stdout.
   usage: li-runner <cpuPercent 5-100> <program> [args...]
   environment LI_LOG: optional file that receives the program's own messages.
   stdin commands (one per line): pause | resume | cap <percent> | quit. When stdin closes, the program is stopped.
   CPU limit = two layers: (1) the Windows Job Object hard cap (smooths the load, but Windows applies it per scheduling period so short bursts get through) and
   (2) a rolling "governor" in this program: every 10 ms it reads the job's real CPU time and keeps a budget bucket that refills at cap% of all cores
   (capacity: LI_BURST_MS of whole-machine time, default 20). When the bucket is empty the program is suspended for a few milliseconds until it refills.
   Result: the use over any window of one second or more stays at or below the cap (plus the burst allowance divided by the window); sub-second peaks are much lower than with the hard cap alone, but it is not an instantaneous ceiling.
   Idle or light programs never touch an empty bucket, so nothing is throttled. LI_GOV=0 turns the governor off, LI_GOV=2 turns the hard cap off and leaves only the governor (used by tests).
   Wide-character version so that folders with Arabic (or any non-English) names work. */
#define _WIN32_WINNT 0x0601
#include <windows.h>
#include <psapi.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>
#include <mmsystem.h>

typedef struct { DWORD ControlFlags; union { DWORD CpuRate; DWORD Weight; struct { WORD MinRate; WORD MaxRate; } d; } u; } CPURATE;
typedef LONG (NTAPI *NtProc)(HANDLE);
static HANDLE job, proc;
static NtProc suspendP, resumeP;
static int capNow = 100, govMode = 1;
static CRITICAL_SECTION cs;
static int userPaused = 0, govSusp = 0, susp = 0; /* susp = what is really done to the process: suspended once, never twice */
static void applySusp(void) {
  EnterCriticalSection(&cs);
  int want = userPaused || govSusp;
  if (want && !susp && suspendP) { suspendP(proc); susp = 1; }
  else if (!want && susp && resumeP) { resumeP(proc); susp = 0; }
  LeaveCriticalSection(&cs);
}

static void setcap(int pct) {
  CPURATE c; ZeroMemory(&c, sizeof c);
  if (pct < 5) pct = 5; if (pct > 100) pct = 100;
  capNow = pct;
  c.ControlFlags = 0x1 | 0x4; /* ENABLE | HARD_CAP */
  c.u.CpuRate = (govMode == 2 ? 100 : pct) * 100;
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
    if (is_cmd(line, "pause")) { userPaused = 1; applySusp(); }
    else if (is_cmd(line, "resume")) { userPaused = 0; applySusp(); }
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
  { wchar_t g[16]; if (GetEnvironmentVariableW(L"LI_GOV", g, 16) > 0) govMode = _wtoi(g); }
  double burstMs = 20; { wchar_t g[16]; if (GetEnvironmentVariableW(L"LI_BURST_MS", g, 16) > 0) burstMs = _wtoi(g); }
  InitializeCriticalSection(&cs); timeBeginPeriod(1);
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
  /* rolling measurement: one sample every 10 ms (wall seconds, job CPU seconds), kept for 12 s */
  enum { NS = 1300 };
  static double sw[NS], sc[NS]; int sn = 0, sh = 0; /* ring: sh = next write, sn = filled */
  static const double WIN[5] = { 0.1, 0.25, 1, 5, 10 }; double pk[5] = { 0, 0, 0, 0, 0 }, wnow[5] = { 0, 0, 0, 0, 0 };
  LARGE_INTEGER fq, q0, q1; QueryPerformanceFrequency(&fq); QueryPerformanceCounter(&q0);
  double lastWall = 0, lastCum = 0, bucket = 0, rate; long govN = 0, ticks = 0; ULONGLONG lastPrint = GetTickCount64();
  JOBOBJECT_BASIC_ACCOUNTING_INFORMATION ai; PROCESS_MEMORY_COUNTERS m;
  for (;;) {
    DWORD w = WaitForSingleObject(proc, 10);
    if (w == WAIT_OBJECT_0 || w == WAIT_FAILED) { DWORD code = 0; GetExitCodeProcess(proc, &code); printf("{\"exit\":%lu}\n", code); fflush(stdout); CloseHandle(proc); CloseHandle(job); return 0; }
    ZeroMemory(&ai, sizeof ai); QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &ai, sizeof ai, NULL);
    QueryPerformanceCounter(&q1); double wall = (double)(q1.QuadPart - q0.QuadPart) / (double)fq.QuadPart, cum = (double)(ai.TotalUserTime.QuadPart + ai.TotalKernelTime.QuadPart) * 1e-7;
    rate = capNow / 100.0 * ncpu; double bmax = ncpu * burstMs / 1000.0;
    if (ticks == 0) bucket = bmax; else { bucket += rate * (wall - lastWall) - (cum - lastCum); if (bucket > bmax) bucket = bmax; }
    lastWall = wall; lastCum = cum; ticks++;
    if (govMode) { int want = bucket < 0; if (want != govSusp) { govSusp = want; if (want) govN++; applySusp(); } }
    sw[sh] = wall; sc[sh] = cum; sh = (sh + 1) % NS; if (sn < NS) sn++;
    /* window use: from the newest sample back to the oldest sample that is at least W seconds old (needs W of history) */
    for (int k = 0; k < 5; k++) {
      if (wall < WIN[k] + 1.0) { wnow[k] = 0; continue; } /* skip start-up */
      int found = 0; double w0 = 0, c0 = 0;
      for (int j = 1; j < sn; j++) { int ix = (sh - 1 - j + NS * 2) % NS; if (wall - sw[ix] >= WIN[k]) { w0 = sw[ix]; c0 = sc[ix]; found = 1; break; } }
      if (!found) { wnow[k] = 0; continue; }
      wnow[k] = (cum - c0) / (wall - w0) / ncpu * 100.0; if (wnow[k] > pk[k]) pk[k] = wnow[k];
    }
    ULONGLONG now = GetTickCount64();
    if (now - lastPrint >= 1000) {
      double pctNow = (cum - sc[(sh - 1 - (sn > 100 ? 100 : sn - 1) + NS * 2) % NS]) / (wall - sw[(sh - 1 - (sn > 100 ? 100 : sn - 1) + NS * 2) % NS]) / ncpu * 100.0; /* last ~1 s */
      ZeroMemory(&m, sizeof m); GetProcessMemoryInfo(proc, &m, sizeof m); lastPrint = now;
      printf("{\"cpu\":%.1f,\"ws\":%.0f,\"peak\":%.0f,\"cap\":%d,\"w1\":%.1f,\"w5\":%.1f,\"w10\":%.1f,\"p100\":%.1f,\"p250\":%.1f,\"p1\":%.1f,\"p5\":%.1f,\"p10\":%.1f,\"gov\":%ld}\n", pctNow, m.WorkingSetSize / 1048576.0, m.PeakWorkingSetSize / 1048576.0, capNow, wnow[2], wnow[3], wnow[4], pk[0], pk[1], pk[2], pk[3], pk[4], govN); fflush(stdout);
    }
  }
}
