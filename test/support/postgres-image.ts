/** Keep in sync with docker-compose.yml. */
export const POSTGRES_IMAGE = 'postgres:18-alpine';

export interface PostgresConnection {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly templateDatabase: string;
}

export const connectionUrl = (connection: PostgresConnection, database: string): string =>
  `postgres://${encodeURIComponent(connection.user)}:${encodeURIComponent(connection.password)}@${connection.host}:${connection.port}/${database}`;
