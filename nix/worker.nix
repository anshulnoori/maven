# Also imported by the monorepo, so every output is prefixed with "maven".
{lib, ...}: {
  perSystem = {pkgs, ...}: let
    nodejs = pkgs.nodejs_24;
    inherit (pkgs) pnpm;
    src = lib.fileset.toSource {
      root = ../.;
      fileset = lib.fileset.unions [
        ../package.json
        ../pnpm-lock.yaml
        ../pnpm-workspace.yaml
        ../src
        ../test
        ../tsconfig.json
        ../vitest.config.ts
        ../wrangler.jsonc
      ];
    };
    # Update this hash whenever pnpm-lock.yaml changes: set it to "",
    # build .#maven-node-modules, and copy the reported hash.
    pnpmDeps = pkgs.fetchPnpmDeps {
      pname = "maven";
      version = "0.0.0";
      inherit src pnpm;
      fetcherVersion = 4;
      hash = "sha256-6XBrZtjQNoSjii83z8ysBR/AaDu3VH+52sx/6ZSn0MY=";
    };
    # autoPatchelfHook makes npm's prebuilt workerd binary run under Nix on Linux.
    nodeModules = pkgs.stdenv.mkDerivation {
      pname = "maven-node-modules";
      version = "0.0.0";
      inherit src pnpmDeps;
      nativeBuildInputs = [nodejs pnpm pkgs.pnpmConfigHook] ++ lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.autoPatchelfHook;
      buildInputs = lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.stdenv.cc.cc.lib;
      dontBuild = true;
      installPhase = ''
        mkdir -p "$out"
        cp -a node_modules "$out/"
      '';
    };
    # pnpm run would check the lockfile over the network, so call the tools directly.
    check = name: command:
      pkgs.stdenvNoCC.mkDerivation {
        name = "maven-${name}";
        inherit src;
        nativeBuildInputs = [nodejs];
        buildPhase = ''
          export HOME=$TMPDIR PATH=$PWD/node_modules/.bin:$PATH SSL_CERT_FILE=${pkgs.cacert}/etc/ssl/certs/ca-bundle.crt
          cp -a ${nodeModules}/node_modules .
          chmod u+w node_modules
          ${command}
        '';
        installPhase = "touch $out";
      };
  in {
    packages.maven-node-modules = nodeModules;

    checks = {
      maven-typecheck = check "typecheck" "tsc --noEmit && tsc --noEmit -p test";
      maven-test = check "test" "vitest run";
    };

    devShells.maven = pkgs.mkShellNoCC {
      packages = [nodejs pnpm];
    };
  };
}
