export type Severity = "error" | "warning";

export interface Issue {
  rule: string;
  severity: Severity;
  path: string;
  line?: number;
  message: string;
}

export class Issues {
  readonly list: Issue[] = [];
  error(rule: string, path: string, message: string, line?: number): void {
    this.list.push({ rule, severity: "error", path, message, line });
  }
  warn(rule: string, path: string, message: string, line?: number): void {
    this.list.push({ rule, severity: "warning", path, message, line });
  }
  get errors(): Issue[] {
    return this.list.filter((i) => i.severity === "error");
  }
  get warnings(): Issue[] {
    return this.list.filter((i) => i.severity === "warning");
  }
  format(): string {
    return this.list
      .map((i) => `${i.severity.toUpperCase()} ${i.rule} ${i.path}${i.line ? `:${i.line}` : ""}: ${i.message}`)
      .join("\n");
  }
}
