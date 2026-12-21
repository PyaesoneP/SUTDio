# The installer's version from the git ref: refs/tags/v0.4.0-beta.2 gives 0.4.0-beta.2, and
# anything that is not a tag gives 0.0.0. The ref arrives as parameters (from environment
# variables in the workflow), never pasted into a script, and a tag must be a plain version:
# a tag such as v1.0.0$(calc) is refused, not run. \z, not $: in .NET, $ also matches before
# a trailing newline.
param([string]$Ref, [string]$RefName)
if ($Ref -notlike "refs/tags/v*") { return "0.0.0" }
if ($RefName -cmatch '^v(\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?)\z') { return $Matches[1] }
throw "Tag '$RefName' is not a version like v0.4.0 or v0.4.0-beta.2"
