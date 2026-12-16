import { useEffect } from "react"
import { CalculatorIcon, ExternalLinkIcon, ServerIcon } from "lucide-react"
import { Link, Router, useLocation } from "wouter"
import accessLogo from "@/assets/access-logo.svg"
import {
  Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarInset, SidebarMenu, SidebarMenuButton,
  SidebarMenuItem, SidebarProvider, SidebarTrigger, useSidebar,
} from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { Calculator } from "./components/calculator"
import { Marquee } from "./components/shared"
import { BillingReference, ResourcePage, sites } from "./components/resource"
import { Badge } from "@/components/ui/badge"
import { ratesCapturedAt, readDates, resources, setting } from "./lib/data"

// Path routes under the Pages base: "/" is the calculator with the billing formula, "/<cluster>" a compute resource, grouped by institution.
const pages = [
  {
    path: "/", group: "", title: "Calculator", heading: "Calculator", subtitle: "ACCESS credits for a Slurm job",
    pills: [] as string[], docUrl: "", icon: CalculatorIcon, body: () => <><Calculator /><BillingReference /></>,
  },
  ...sites.map(([site, cluster]) => {
    const r = resources.find(r => r.cluster === cluster)
    return {
      path: `/${cluster}`, group: r?.institution ?? "", title: site, heading: site, subtitle: r?.institution ?? "",
      pills: [cluster, r?.arch, ...setting(cluster, "SLURM_VERSION").map(v => `Slurm ${v}`), `PriorityFlags ${setting(cluster, "PriorityFlags").join("") || "(sum)"}`,
        ...setting(cluster, "JobDefaults").filter(v => v !== "(null)").map(v => `JobDefaults ${v}`)].filter((x): x is string => !!x),
      docUrl: r?.doc_url ?? "", icon: ServerIcon, body: () => <ResourcePage key={cluster} site={site} cluster={cluster} />,
    }
  }),
]
const groups = [...new Set(pages.map(p => p.group))].filter(Boolean).sort() // the calculator ("") is the logo button instead

function AppSidebar({ current }: { current: (typeof pages)[number] }) {
  const { setOpenMobile } = useSidebar()
  return (
    <Sidebar>
      <SidebarHeader>
        {/* The app's name and its calculator page in one button, as tall as the page title and subtitle beside it. */}
        <Link href="/" onClick={() => setOpenMobile(false)}
          className="mt-1.5 grid h-13 content-center justify-items-start gap-1 rounded-lg border bg-background px-3 hover:bg-sidebar-accent">
          <img src={accessLogo} alt="ACCESS" className="h-4 dark:rounded dark:bg-white dark:p-0.5" />
          <span className="text-sm leading-none font-medium tracking-wide">Calculator</span>
        </Link>
      </SidebarHeader>
      <SidebarContent>
        {groups.map(g => (
          <SidebarGroup key={g}>
            <SidebarGroupLabel><Marquee text={g} title={g} /></SidebarGroupLabel>
            <SidebarMenu>
              {pages.filter(p => p.group === g).map(p => (
                <SidebarMenuItem key={p.path}>
                  <SidebarMenuButton isActive={p === current} render={<Link href={p.path} onClick={() => setOpenMobile(false)} />}>
                    <p.icon /> {p.title}
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter className="px-4 text-xs text-muted-foreground">
        <p>Slurm read {readDates}</p>
        <p>ACCESS rates {ratesCapturedAt}</p>
      </SidebarFooter>
    </Sidebar>
  )
}

export default function App() {
  return <Router base={import.meta.env.BASE_URL.replace(/\/$/, "")}><Shell /></Router>
}

function Shell() {
  const [path, navigate] = useLocation()
  // Old "#<cluster>" permalinks move to "/<cluster>".
  useEffect(() => { if (location.hash.length > 1) navigate(`/${location.hash.slice(1)}`, { replace: true }) }, [navigate])
  const page = pages.find(p => p.path === path.replace(/(.)\/$/, "$1")) ?? pages[0] // "/delta/" is "/delta"
  return (
    <TooltipProvider>
      <SidebarProvider>
        <AppSidebar current={page} />
        <SidebarInset className="min-w-0">
          <div className="grid content-start gap-6 px-4 py-6 md:px-3.5 md:pt-3.5 md:pb-8">
            <header className="flex items-start gap-2">
              <SidebarTrigger className="-ml-1 md:hidden" />
              {/* On desktop the title centers on the sidebar logo and the pills on its first nav item. */}
              <div className="grid">
                <h1 className="text-2xl leading-7 font-semibold tracking-tight">{page.heading}</h1>
                <p className="text-muted-foreground">{page.subtitle}</p>
                {(page.pills.length > 0 || page.docUrl) && <div className="flex flex-wrap gap-1.5 pt-1">
                  {page.pills.map(x => <Badge key={x} variant="outline">{x}</Badge>)}
                  {page.docUrl && <Badge variant="outline" render={<a href={page.docUrl} target="_blank" rel="noreferrer" />}>Docs <ExternalLinkIcon /></Badge>}
                </div>}
              </div>
            </header>
            {page.body()}
          </div>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  )
}
