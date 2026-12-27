CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text NOT NULL,email text NOT NULL UNIQUE,password_hash text NOT NULL,created_at timestamptz DEFAULT now());
CREATE TABLE properties(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),name text NOT NULL,location text NOT NULL,value bigint NOT NULL CHECK(value>0),currency text NOT NULL DEFAULT 'EUR' CHECK(currency IN ('EUR','USD','INR','AED')),created_by uuid REFERENCES users(id),quorum int NOT NULL DEFAULT 1,created_at timestamptz DEFAULT now());
CREATE TABLE owners(property uuid REFERENCES properties(id),user_id uuid REFERENCES users(id),bps int NOT NULL CHECK(bps BETWEEN 0 AND 10000),PRIMARY KEY(property,user_id));
CREATE TABLE ownership_versions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),property uuid REFERENCES properties(id),shares jsonb NOT NULL,approved_at timestamptz DEFAULT now());
CREATE TABLE installments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),property uuid REFERENCES properties(id),label text NOT NULL,due date NOT NULL,amount bigint NOT NULL CHECK(amount>0),created_at timestamptz DEFAULT now());
CREATE TABLE obligations(installment uuid REFERENCES installments(id),user_id uuid REFERENCES users(id),amount bigint NOT NULL CHECK(amount>=0),PRIMARY KEY(installment,user_id));
CREATE TABLE payments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),property uuid REFERENCES properties(id),payer uuid REFERENCES users(id),beneficiary uuid REFERENCES users(id),amount bigint NOT NULL CHECK(amount<>0),ref text NOT NULL,paid_at date NOT NULL,proof uuid,corrects uuid REFERENCES payments(id),created_at timestamptz DEFAULT now());
CREATE TABLE allocations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),property uuid REFERENCES properties(id),payment uuid REFERENCES payments(id),installment uuid REFERENCES installments(id),amount bigint NOT NULL CHECK(amount<>0),corrects uuid REFERENCES allocations(id),created_at timestamptz DEFAULT now());
CREATE TABLE reimbursements(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),property uuid REFERENCES properties(id),debtor uuid REFERENCES users(id),creditor uuid REFERENCES users(id),amount bigint NOT NULL CHECK(amount<>0),ref text NOT NULL,paid_at date NOT NULL,corrects uuid REFERENCES reimbursements(id),created_at timestamptz DEFAULT now());
CREATE TABLE requests(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),property uuid REFERENCES properties(id),type text NOT NULL,payload jsonb NOT NULL,submitter uuid REFERENCES users(id),eligible uuid[] NOT NULL,required int NOT NULL,status text NOT NULL DEFAULT 'pending',reason text,created_at timestamptz DEFAULT now(),resolved_at timestamptz);
CREATE TABLE votes(request uuid REFERENCES requests(id),reviewer uuid REFERENCES users(id),decision text NOT NULL,reason text,created_at timestamptz DEFAULT now(),PRIMARY KEY(request,reviewer));
CREATE TABLE invitations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),property uuid REFERENCES properties(id),email text NOT NULL,token_hash text NOT NULL,status text NOT NULL DEFAULT 'invited',expires_at timestamptz NOT NULL,accepted_by uuid REFERENCES users(id),created_at timestamptz DEFAULT now());
CREATE TABLE proofs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),property uuid REFERENCES properties(id),owner uuid REFERENCES users(id),name text NOT NULL,mime text NOT NULL,path text NOT NULL,created_at timestamptz DEFAULT now());
CREATE TABLE reminders(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),installment uuid REFERENCES installments(id),user_id uuid REFERENCES users(id),day date NOT NULL,status text NOT NULL DEFAULT 'pending',attempts int NOT NULL DEFAULT 0,sent_at timestamptz,UNIQUE(installment,user_id,day));
CREATE TABLE audit(id bigserial PRIMARY KEY,property uuid REFERENCES properties(id),actor uuid REFERENCES users(id),event text NOT NULL,detail jsonb NOT NULL DEFAULT '{}',created_at timestamptz DEFAULT now());
CREATE INDEX ON payments(property); CREATE INDEX ON allocations(payment); CREATE INDEX ON allocations(installment); CREATE INDEX ON requests(property,status); CREATE INDEX ON audit(property);

-- Development schema additions (fresh-volume initialization)
ALTER TABLE proofs ADD COLUMN payment uuid REFERENCES payments(id);
CREATE TABLE operation_keys(actor uuid NOT NULL REFERENCES users(id), key text NOT NULL, fingerprint text NOT NULL, response jsonb, PRIMARY KEY(actor,key));
CREATE INDEX ON proofs(payment);
CREATE INDEX ON payments(property,paid_at);
CREATE INDEX ON reimbursements(property,paid_at);

CREATE TABLE password_resets(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id uuid REFERENCES users(id),token_hash text UNIQUE NOT NULL,expires_at timestamptz NOT NULL,used_at timestamptz);
