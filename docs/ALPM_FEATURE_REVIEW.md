# Feature comparison and implementation scope

The public ALPM v3 README (https://github.com/atyrolabs/alpm) was used only to identify feature categories. No ALPM source files, interface, artwork, or branding were imported. Nimbus keeps its existing stack and design.

| Feature area | Nimbus status |
| --- | --- |
| Lifecycle and duration/expiry | Existing service lifecycle and expiry actions |
| Dark/light and responsive UI | Existing |
| Node capacity, audit trail and location | Existing; dashboard now also displays healthy-node assigned capacity |
| Workload telemetry | Added current container CPU, RAM, data directory size, network and block I/O with polling; no persisted charts |
| IP pool | Free TCP lease for new supported Java Minecraft installations; released on service deletion; host port preserved on normal upgrade |
| Domain alias | Added per allocation, optional DNS-only hostname, editable by admins; customer display and copy |
| Proxmox QEMU/KVM and LXC, full hardware editor, OS reinstall and clone | Not implemented: current compute agent manages Docker only. Requires dedicated virtualization provider and isolation testing |
| noVNC, node root console | Not implemented: requires virtual machine console provider, access control and secure session binding |
| Historical RRD graphs | Not implemented |
| Discord 2FA, scoped API keys with CIDR policies, upstream version checking | Not implemented in this change |

Deployment: upgrade existing compute agents first using the new installer/upgrade-node.sh on main after merge. Then upgrade the panel normally. The upgrade script preserves existing enrollment and workload data. See DOMAIN_GUIDE.md for DNS and allocation details.

Verification checklist: create DNS-only record; create free TCP allocation; install Java Minecraft on the same node; verify the Docker port binding and connect from a client; change hostname and verify customer display; perform a software upgrade and verify port preserved; stop server and verify telemetry does not invent usage; delete service and verify lease released. Test customer access across two accounts and invalid allocation inputs. Existing servers without published ports are not automatically migrated.
