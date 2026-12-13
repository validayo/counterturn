"""Set a per-process ceiling in the disposable simulation child only."""

import sys

MEMORY = 128 * 1024 * 1024


def limit_memory(memory=MEMORY):
    if sys.platform != "win32":
        import resource

        _, hard = resource.getrlimit(resource.RLIMIT_AS)
        ceiling = memory if hard == resource.RLIM_INFINITY else min(hard, memory)
        resource.setrlimit(resource.RLIMIT_AS, (ceiling, ceiling))
        return

    import ctypes as ct
    from ctypes.wintypes import DWORD, HANDLE

    class Basic(ct.Structure):
        _fields_ = [
            ("times", ct.c_int64 * 2),
            ("flags", DWORD),
            ("working_set", ct.c_size_t * 2),
            ("processes", DWORD),
            ("affinity", ct.c_size_t),
            ("priority", DWORD),
            ("scheduling", DWORD),
        ]

    class Extended(ct.Structure):
        _fields_ = [
            ("basic", Basic),
            ("io", ct.c_uint64 * 6),
            ("process_memory", ct.c_size_t),
            ("other", ct.c_size_t * 3),
        ]

    kernel = ct.WinDLL("kernel32", use_last_error=True)
    kernel.CreateJobObjectW.restype = HANDLE
    kernel.SetInformationJobObject.argtypes = [HANDLE, ct.c_int, ct.c_void_p, DWORD]
    kernel.AssignProcessToJobObject.argtypes = [HANDLE, HANDLE]
    kernel.GetCurrentProcess.restype = HANDLE
    job = kernel.CreateJobObjectW(None, None)
    info = Extended()
    info.basic.flags = 0x100  # JOB_OBJECT_LIMIT_PROCESS_MEMORY
    info.process_memory = memory
    if (
        not job
        or not kernel.SetInformationJobObject(job, 9, ct.byref(info), ct.sizeof(info))
        or not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess())
    ):
        raise ct.WinError(ct.get_last_error())
    # Keep the job handle open for the lifetime of this short-lived process.
