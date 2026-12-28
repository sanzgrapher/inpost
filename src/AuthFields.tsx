import { Select } from "./ui";
import { VarField, type EnvVarHoverProps } from "./EnvVarHover";
import { parseAuthJson, type AuthType } from "./reqMeta";

/** Bearer / Basic / API key inputs — shared by the request Auth tab and collection/folder auth. */
export function AuthFields({
  authType,
  authJson,
  onChange,
  envHover,
}: {
  authType: AuthType;
  authJson: string;
  onChange: (authJson: string) => void;
  envHover: EnvVarHoverProps;
}) {
  const f = parseAuthJson(authJson);
  const patch = (p: Record<string, string>) => onChange(JSON.stringify({ ...f, ...p }));

  if (authType === "bearer") {
    return (
      <div className="auth-fields">
        <label>
          Token
          <VarField
            className="ui-input"
            value={f.token ?? ""}
            onChange={(token) => patch({ token })}
            placeholder="{{token}}"
            {...envHover}
          />
        </label>
      </div>
    );
  }
  if (authType === "basic") {
    return (
      <div className="auth-fields">
        <label>
          Username
          <VarField
            className="ui-input"
            value={f.username ?? ""}
            onChange={(username) => patch({ username })}
            {...envHover}
          />
        </label>
        <label>
          Password
          <VarField
            className="ui-input"
            type="password"
            value={f.password ?? ""}
            onChange={(password) => patch({ password })}
            {...envHover}
          />
        </label>
      </div>
    );
  }
  if (authType === "apikey") {
    return (
      <div className="auth-fields">
        <label>
          Key
          <VarField
            className="ui-input"
            value={f.key ?? ""}
            onChange={(key) => patch({ key })}
            placeholder="X-Api-Key"
            {...envHover}
          />
        </label>
        <label>
          Value
          <VarField
            className="ui-input"
            value={f.value ?? ""}
            onChange={(value) => patch({ value })}
            placeholder="{{apiKey}}"
            {...envHover}
          />
        </label>
        <label>
          Add to
          <Select
            label="Add to"
            value={f.in ?? "header"}
            options={[
              { id: "header", label: "Header" },
              { id: "query", label: "Query param" },
            ]}
            onChange={(id) => patch({ in: id })}
          />
        </label>
      </div>
    );
  }
  return null;
}
