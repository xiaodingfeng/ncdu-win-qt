//! Process memory probe for heavy operations.
//!
//! Performance work must not grow resident memory. Each heavy path wraps its
//! work in a `MemSpan`, which samples `GetProcessMemoryInfo` once at entry and
//! once at drop and logs the private-byte delta, working set and peak working
//! set. Two samples per operation, so the probe stays enabled in release builds.

use std::time::Instant;

use windows_sys::Win32::System::ProcessStatus::{
    GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
};
use windows_sys::Win32::System::Threading::GetCurrentProcess;

const MB: u64 = 1024 * 1024;

#[derive(Clone, Copy, Default)]
struct Sample {
    private: u64,
    working_set: u64,
    peak_working_set: u64,
}

fn sample() -> Sample {
    let mut counters: PROCESS_MEMORY_COUNTERS_EX = unsafe { std::mem::zeroed() };
    counters.cb = std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
    let ok = unsafe {
        GetProcessMemoryInfo(
            GetCurrentProcess(),
            &mut counters as *mut PROCESS_MEMORY_COUNTERS_EX as *mut PROCESS_MEMORY_COUNTERS,
            counters.cb,
        )
    };
    if ok == 0 {
        return Sample::default();
    }
    Sample {
        private: counters.PrivateUsage as u64,
        working_set: counters.WorkingSetSize as u64,
        peak_working_set: counters.PeakWorkingSetSize as u64,
    }
}

/// Logs the memory cost of one heavy operation when dropped.
pub(crate) struct MemSpan {
    label: &'static str,
    started: Instant,
    start: Sample,
}

pub(crate) fn span(label: &'static str) -> MemSpan {
    MemSpan {
        label,
        started: Instant::now(),
        start: sample(),
    }
}

impl Drop for MemSpan {
    fn drop(&mut self) {
        let end = sample();
        let delta = end.private as i64 - self.start.private as i64;
        log::info!(
            "[mem] {}: {} ms | private {} -> {} MB ({:+.1} MB) | working set {} MB | peak {} MB",
            self.label,
            self.started.elapsed().as_millis(),
            self.start.private / MB,
            end.private / MB,
            delta as f64 / MB as f64,
            end.working_set / MB,
            end.peak_working_set / MB,
        );
    }
}
