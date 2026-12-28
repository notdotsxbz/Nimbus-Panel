import { Controller, Get, Query } from "@nestjs/common";
import { CurrentUser, isStaffRole, type AuthUser } from "./auth.decorators";
import { searchRows } from "./elastic-search";

const ADMIN = [
  {
    "href": "/admin",
    "label": "Dashboard"
  },
  {
    "href": "/admin/activity",
    "label": "Activity"
  },
  {
    "href": "/admin/users",
    "label": "Users"
  },
  {
    "href": "/admin/tickets",
    "label": "Support Tickets"
  },
  {
    "href": "/admin/virtual-machines",
    "label": "Virtual Machines"
  },
  {
    "href": "/admin/nodes",
    "label": "Nodes"
  },
  {
    "href": "/admin/network",
    "label": "Allocations"
  },
  {
    "href": "/admin/services",
    "label": "All Services"
  },
  {
    "href": "/admin/software",
    "label": "Software & Versions"
  },
  {
    "href": "/admin/domains",
    "label": "Domains"
  },
  {
    "href": "/admin/backups",
    "label": "Backups"
  },
  {
    "href": "/admin/appearance",
    "label": "Appearance"
  },
  {
    "href": "/admin/api-keys",
    "label": "API Keys"
  },
  {
    "href": "/admin/portal",
    "label": "Customer Experience"
  },
  {
    "href": "/account",
    "label": "Account Settings"
  },
  {
    "href": "/admin/settings",
    "label": "Settings"
  }
];
const DASHBOARD = [
  {
    "href": "/dashboard",
    "label": "Dashboard"
  },
  {
    "href": "/dashboard/metrics",
    "label": "Resource History"
  },
  {
    "href": "/dashboard/services",
    "label": "My Services"
  },
  {
    "href": "/dashboard/domains",
    "label": "My Domains"
  },
  {
    "href": "/dashboard/links",
    "label": "Useful Links"
  },
  {
    "href": "/dashboard/support",
    "label": "Support"
  },
  {
    "href": "/dashboard/backups",
    "label": "Backups"
  },
  {
    "href": "/account",
    "label": "Account Settings"
  }
];

@Controller("search")
export class NavigationSearchController {
  @Get("navigation")
  async search(@CurrentUser() user: AuthUser, @Query("q") q = "", @Query("scope") scope = "dashboard") {
    const rows = scope === "admin" && isStaffRole(user.role) ? ADMIN : DASHBOARD;
    const ranked = await searchRows("navigation", rows, q, row => row.href, row => [row.label, row.href]);
    return { ids: ranked.map(row => row.href) };
  }
}
