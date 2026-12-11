#!/usr/bin/env bash
set -euo pipefail

# Keep context to recognize inline test modules and multiline audit calls.
git diff --no-ext-diff --no-textconv --unified=2147483647 "$@" -- 'backend/src/**/*.rs' |
  awk -v ci="$([[ ${1:-} == --cached ]] || echo 1)" '
    /^diff --git / { test_module = cfg_test = audit_call = audit_added = 0 }
    /^\+\+\+ / { path = substr($0, 7); next }
    /^@@ / {
      split($0, hunk, " ")
      line = substr(hunk[3], 2) + 0
      next
    }
    /^[ +]/ {
      added = substr($0, 1, 1) == "+"
      code = substr($0, 2)
      if (code ~ /^#\[cfg\(test\)\]/) cfg_test = 1
      if (cfg_test && code ~ /^(pub )?mod .*\{$/) test_module = 1
      if (code ~ /^[[:alpha:]]/) cfg_test = 0

      if (added && path ~ /^backend\/src\/routes\/[^/]+\.rs$/ &&
          (code ~ /routes::/ ||
           (code ~ /super::[a-z_][a-z0-9_]*::/ && code !~ /super::(super|row_test_support)::/) ||
           code ~ /use[[:space:]]+super::(admin|attendance|auth|inspections|messages|notifications|pre_ojt_records|profile|superadmin|tasks|uploads)([[:space:];,}]|$)/)) {
        violation("Cross-route imports are forbidden")
      }
      if (added &&
          (code ~ /\.role[[:space:]]*==[[:space:]]*"(ADMIN|STUDENT|SUPERADMIN)"/ ||
           (code ~ /\.role\.as_str\(\)/ && code !~ /Role::parse\(/)) &&
          !(ci && (test_module || path ~ /(_tests?\.rs|\/tests\/)/))) {
        violation("Use the typed Role instead of a raw role comparison")
      }
      if (code ~ /write_audit_log[[:alnum:]_]*[[:space:]]*\(/) {
        audit_call = 1
        audit_added = added
        if (added && code ~ /let[[:space:]]+_[[:space:]]*=/) {
          violation("Handle audit write failures")
        }
      }
      if (audit_call && (added || audit_added) && code ~ /\.ok\(\)|write_audit_log.*let _ =/) {
        violation("Handle audit write failures")
      }
      if (code ~ /;[[:space:]]*$/) audit_call = 0
      if (code ~ /^}/) test_module = 0
      line++
    }
    END { exit failed }
    function violation(message) {
      printf "%s:%d: %s (see CODING_STANDARDS.md)\n", path, line, message > "/dev/stderr"
      failed = 1
    }
  '
