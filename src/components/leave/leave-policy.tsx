import { LEAVE_POLICY } from "@/lib/leave";
import { cn } from "../ui/cn";

/** The company's leave policy, as the handbook states it: on the employee's Leaves page and the Leave types tab. */
export function LeavePolicy({ className }: { className?: string }) {
  return (
    <section aria-label="Leave policy" className={cn("flex flex-col gap-2 rounded-[20px] bg-card p-4 shadow-raised", className)}>
      <h2 className="m-0 text-sm font-medium">Leave policy</h2>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-[12px] leading-[18px] text-muted marker:text-placeholder">
        {LEAVE_POLICY.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}
