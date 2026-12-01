declare namespace Deno {
  const env: {
    get(key: string): string | undefined;
    toObject(): Record<string, string>;
  };
}

declare module 'https://deno.land/std@0.201.0/http/server.ts' {
  export function serve(
    handler: (req: Request) => Response | Promise<Response>
  ): Promise<void>;
}

declare module 'https://deno.land/x/denomailer@1.6.0/mod.ts' {
  export interface SMTPClientConfig {
    connection: {
      hostname: string;
      port: number;
      tls: boolean;
      auth?: {
        username: string;
        password: string;
      };
    };
  }

  export class SMTPClient {
    constructor(config: SMTPClientConfig);
    send(mail: {
      from: string;
      to: string | string[];
      subject: string;
      content?: string;
      html?: string;
    }): Promise<void>;
    close(): Promise<void>;
  }
}
