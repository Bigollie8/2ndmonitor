//! GPU use on macOS: the `PerformanceStatistics` dictionary the graphics driver
//! publishes on its `IOAccelerator` registry entry.

use core_foundation_sys::base::{kCFAllocatorDefault, CFGetTypeID, CFRelease, CFTypeRef};
use core_foundation_sys::dictionary::{
    CFDictionaryGetTypeID, CFDictionaryGetValue, CFDictionaryRef, CFMutableDictionaryRef,
};
use core_foundation_sys::number::{kCFNumberFloat64Type, CFNumberGetTypeID, CFNumberGetValue, CFNumberRef};
use core_foundation_sys::string::{
    kCFStringEncodingUTF8, CFStringCreateWithCString, CFStringGetCString, CFStringGetTypeID, CFStringRef,
};
use std::ffi::{c_char, c_void, CStr};

type IoObject = u32;

#[link(name = "IOKit", kind = "framework")]
extern "C" {
    fn IOServiceMatching(name: *const c_char) -> CFMutableDictionaryRef;
    /// Consumes `matching`.
    fn IOServiceGetMatchingServices(port: u32, matching: CFDictionaryRef, iter: *mut IoObject) -> i32;
    fn IOIteratorNext(iter: IoObject) -> IoObject;
    fn IOObjectRelease(object: IoObject) -> i32;
    fn IORegistryEntryCreateCFProperty(
        entry: IoObject,
        key: CFStringRef,
        allocator: *const c_void,
        options: u32,
    ) -> CFTypeRef;
}

pub struct Gpu {
    pub percent: f32,
    /// Marketing name, e.g. "Apple M4". Apple Silicon only.
    pub model: Option<String>,
}

/// The busiest GPU: a Mac with two drives the app from either.
pub fn read() -> Option<Gpu> {
    let mut best: Option<Gpu> = None;
    // SAFETY: every object returned by a Create/Next call is released exactly
    // once below, and each value is type-checked before it is read.
    unsafe {
        let mut iter: IoObject = 0;
        let matching = IOServiceMatching(c"IOAccelerator".as_ptr());
        if matching.is_null() || IOServiceGetMatchingServices(0, matching as CFDictionaryRef, &mut iter) != 0 {
            return None;
        }
        loop {
            let service = IOIteratorNext(iter);
            if service == 0 {
                break;
            }
            if let Some(percent) = utilization(service) {
                if best.as_ref().map_or(true, |b| percent > b.percent) {
                    best = Some(Gpu { percent, model: model(service) });
                }
            }
            IOObjectRelease(service);
        }
        IOObjectRelease(iter);
    }
    best
}

unsafe fn with_string<T>(s: &CStr, f: impl FnOnce(CFStringRef) -> T) -> Option<T> {
    let key = CFStringCreateWithCString(kCFAllocatorDefault, s.as_ptr(), kCFStringEncodingUTF8);
    if key.is_null() {
        return None;
    }
    let out = f(key);
    CFRelease(key as CFTypeRef);
    Some(out)
}

/// A registry property, released once `f` has read it.
unsafe fn with_property<T>(
    service: IoObject,
    name: &CStr,
    f: impl FnOnce(CFTypeRef) -> Option<T>,
) -> Option<T> {
    let value = with_string(name, |key| {
        IORegistryEntryCreateCFProperty(service, key, kCFAllocatorDefault as *const c_void, 0)
    })?;
    if value.is_null() {
        return None;
    }
    let out = f(value);
    CFRelease(value);
    out
}

unsafe fn utilization(service: IoObject) -> Option<f32> {
    with_property(service, c"PerformanceStatistics", |stats| {
        if CFGetTypeID(stats) != CFDictionaryGetTypeID() {
            return None;
        }
        // Borrowed from the dictionary, not ours to release.
        let value = with_string(c"Device Utilization %", |key| {
            CFDictionaryGetValue(stats as CFDictionaryRef, key as *const c_void)
        })?;
        if value.is_null() || CFGetTypeID(value) != CFNumberGetTypeID() {
            return None;
        }
        let mut percent = 0f64;
        CFNumberGetValue(value as CFNumberRef, kCFNumberFloat64Type, &mut percent as *mut f64 as *mut c_void);
        Some(percent as f32)
    })
}

unsafe fn model(service: IoObject) -> Option<String> {
    with_property(service, c"model", |value| {
        if CFGetTypeID(value) != CFStringGetTypeID() {
            return None;
        }
        let mut buf = [0 as c_char; 128];
        let ok = CFStringGetCString(value as CFStringRef, buf.as_mut_ptr(), buf.len() as isize, kCFStringEncodingUTF8);
        (ok != 0).then(|| CStr::from_ptr(buf.as_ptr()).to_string_lossy().into_owned())
    })
}

#[cfg(test)]
mod tests {
    /// A virtual machine (a CI runner) may have no accelerator to read.
    #[test]
    fn reads_the_real_gpu_when_there_is_one() {
        let Some(gpu) = super::read() else { return };
        println!("{:?} at {}%", gpu.model, gpu.percent);
        assert!((0.0..=100.0).contains(&gpu.percent));
    }
}
