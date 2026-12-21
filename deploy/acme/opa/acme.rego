# Acme's own policy, in Open Policy Agent. Cordon asks POST /v1/data/cordon/allow with
#   input = { subject: { id, roles, email, claims }, tenantId, action, resource, context }
# where action is the permission (refunds:create, cordon:audit.read, ...). Change a grant here and the very
# next screen or action follows it.
package cordon

import rego.v1

grants := {
	"viewer": {"invoices:read"},
	"support": {"invoices:read", "refunds:create", "credits:read", "credits:issue"},
	"finance_manager": {"invoices:read", "refunds:create", "credits:read", "credits:issue", "cordon:audit.read"},
	# Acme's platform team runs Cordon: they change the rules (one proposes, another approves) and read every log.
	"cordon_admin": {"cordon:manifest.propose", "cordon:manifest.approve", "cordon:audit.read", "cordon:audit.read.all"},
}

default allow := false

allow if {
	input.tenantId == "acme"
	some role in input.subject.roles
	input.action in grants[role]
}
