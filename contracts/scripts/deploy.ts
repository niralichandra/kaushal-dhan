import { ethers, network } from "hardhat";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Deploys KaushalCreditLedger + TaskEscrow to a LOCAL development network and wires roles.
 *
 * The deployer becomes DEFAULT_ADMIN. The backend operator (OPERATOR_ADDRESS, defaulting to the
 * deployer) receives ISSUER_ROLE on the ledger and OPERATOR/ARBITER roles on the escrow.
 * The escrow contract is the only ledger OPERATOR, so credits move only via escrow.
 */
async function main() {
  if (network.name !== "localhost" && network.name !== "hardhat") {
    throw new Error(`Refusing to deploy to "${network.name}": this script is for local development only.`);
  }

  const [deployer] = await ethers.getSigners();
  const operator = parseOperator(process.env.OPERATOR_ADDRESS, deployer.address);
  const cap = parseCap(process.env.ISSUANCE_CAP_KSC);

  const ledger = await ethers.deployContract("KaushalCreditLedger", [deployer.address, cap]);
  await ledger.waitForDeployment();
  const escrow = await ethers.deployContract("TaskEscrow", [deployer.address, await ledger.getAddress()]);
  await escrow.waitForDeployment();

  await (await ledger.grantRole(await ledger.ISSUER_ROLE(), operator)).wait();
  await (await ledger.grantRole(await ledger.OPERATOR_ROLE(), await escrow.getAddress())).wait();
  await (await escrow.grantRole(await escrow.OPERATOR_ROLE(), operator)).wait();
  await (await escrow.grantRole(await escrow.ARBITER_ROLE(), operator)).wait();

  const { chainId } = await ethers.provider.getNetwork();
  const deployment = {
    network: network.name,
    chainId: Number(chainId),
    deployedAt: new Date().toISOString(),
    operator,
    issuanceCap: cap.toString(),
    contracts: {
      KaushalCreditLedger: await ledger.getAddress(),
      TaskEscrow: await escrow.getAddress(),
    },
  };

  const dir = path.join(__dirname, "..", "deployments");
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${network.name}.json`);
  writeFileSync(file, JSON.stringify(deployment, null, 2));

  console.log("Deployed:", deployment.contracts);
  console.log("Operator:", operator);
  console.log("Wrote", file);
}

function parseOperator(raw: string | undefined, fallback: string): string {
  if (!raw?.trim()) return fallback;
  if (!ethers.isAddress(raw.trim())) {
    throw new Error(`OPERATOR_ADDRESS "${raw}" is not a valid EVM address.`);
  }
  return ethers.getAddress(raw.trim()); // normalise to checksum form
}

function parseCap(raw: string | undefined): bigint {
  const value = raw?.trim() || "1000000";
  if (!/^\d+$/.test(value) || BigInt(value) === 0n) {
    throw new Error(`ISSUANCE_CAP_KSC "${value}" must be a positive whole number.`);
  }
  return BigInt(value);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
