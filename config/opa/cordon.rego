# Example policy for Cordon's OPA adapter (FACET_POLICY=opa), equivalent to the demo company's roles.
# Cordon asks two things on every call:
#   data.cordon.roles  with input.user = {id, tenant, roles (from the token), attributes} -> list of roles
#   data.cordon.allow  with input.user and input.permission (and input.resource)      -> true, or {allow, reason}
# A role taken away in data.assignments applies to the very next render or action.
package cordon

import rego.v1

# Live role assignments, by tenant and user (load as data, or replace with your own source).
default roles := []

roles := data.assignments[input.user.tenant][input.user.id] if {
	data.assignments[input.user.tenant][input.user.id]
}

grants := {
	"viewer": {"invoices:read"},
	"support": {"invoices:read", "refunds:create", "credits:read", "credits:issue"},
	"finance_manager": {"invoices:read", "refunds:create", "credits:read", "credits:issue", "cordon:audit.read"},
}

default allow := false

allow if {
	some role in roles
	input.permission in grants[role]
}
