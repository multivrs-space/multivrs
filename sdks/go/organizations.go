package multivrs

import "context"

// Organizations manages the organizations in your app. Everywhere, an
// organization is its id or its slug.
type Organizations struct{ auth *Auth }

type Organization struct {
	ID              string  `json:"id"`
	Slug            string  `json:"slug"`
	Name            string  `json:"name"`
	ImageURL        *string `json:"image_url"`
	Members         int     `json:"members"`
	PublicMetadata  Object  `json:"public_metadata"`
	PrivateMetadata Object  `json:"private_metadata"`
	CreatedAt       string  `json:"created_at"`
}

type Member struct {
	UserID string   `json:"user_id"`
	Email  *string  `json:"email"`
	Name   *string  `json:"name"`
	Role   string   `json:"role"`
	Teams  []string `json:"teams"`
}

type Invitation struct {
	ID        string `json:"id"`
	Email     string `json:"email"`
	Role      string `json:"role"`
	ExpiresAt string `json:"expires_at"`
}

type Domain struct {
	ID     string `json:"id"`
	Domain string `json:"domain"`
	Mode   string `json:"mode"`
	Role   string `json:"role"`
	// Record is what they add to their DNS before VerifyDomain.
	Record *struct{ Type, Name, Value string } `json:"record"`
}

type Team struct {
	ID      string `json:"id"`
	Slug    string `json:"slug"`
	Name    string `json:"name"`
	Members int    `json:"members"`
}

func (o Organizations) do(ctx context.Context, method string, body any, parts ...string) error {
	return o.auth.call(ctx, method, "organizations/"+path(parts...), nil, body, nil)
}

func (o Organizations) List(ctx context.Context, page Page) (*List[Organization], error) {
	return read[List[Organization]](o.auth, ctx, "GET", "organizations", page.query(), nil)
}

func (o Organizations) Get(ctx context.Context, organization string) (*Organization, error) {
	return read[Organization](o.auth, ctx, "GET", path("organizations", organization), nil, nil)
}

// Create needs a "name". "created_by" is the id of the user to make its first admin.
func (o Organizations) Create(ctx context.Context, details Object) (*Organization, error) {
	return read[Organization](o.auth, ctx, "POST", "organizations", nil, details)
}

func (o Organizations) Update(ctx context.Context, organization string, changes Object) (*Organization, error) {
	return read[Organization](o.auth, ctx, "PATCH", path("organizations", organization), nil, changes)
}

func (o Organizations) Delete(ctx context.Context, organization string) error {
	return o.do(ctx, "DELETE", nil, organization)
}

func (o Organizations) Members(ctx context.Context, organization string, page Page) (*List[Member], error) {
	return read[List[Member]](o.auth, ctx, "GET", path("organizations", organization, "members"), page.query(), nil)
}

// AddMember puts someone straight in, with no email. An empty role is "member".
func (o Organizations) AddMember(ctx context.Context, organization, userID, role string) error {
	body := Object{"user_id": userID}
	if role != "" {
		body["role"] = role
	}
	return o.do(ctx, "POST", body, organization, "members")
}

func (o Organizations) SetRole(ctx context.Context, organization, userID, role string) error {
	return o.do(ctx, "PATCH", Object{"role": role}, organization, "members", userID)
}

func (o Organizations) RemoveMember(ctx context.Context, organization, userID string) error {
	return o.do(ctx, "DELETE", nil, organization, "members", userID)
}

func (o Organizations) Invitations(ctx context.Context, organization string) ([]Invitation, error) {
	return readAll[Invitation](o.auth, ctx, path("organizations", organization, "invitations"))
}

// Invited says who was emailed, and who was left out and why.
type Invited struct {
	Invited []string `json:"invited"`
	Skipped []struct {
		Email  string `json:"email"`
		Reason string `json:"reason"`
	} `json:"skipped"`
}

// Invite emails people a link to join. An empty role is "member".
func (o Organizations) Invite(ctx context.Context, organization string, emails []string, role string) (*Invited, error) {
	body := Object{"emails": emails}
	if role != "" {
		body["role"] = role
	}
	return read[Invited](o.auth, ctx, "POST", path("organizations", organization, "invitations"), nil, body)
}

func (o Organizations) RevokeInvitation(ctx context.Context, organization, invitationID string) error {
	return o.do(ctx, "DELETE", nil, organization, "invitations", invitationID)
}

func (o Organizations) Domains(ctx context.Context, organization string) ([]Domain, error) {
	return readAll[Domain](o.auth, ctx, path("organizations", organization, "domains"))
}

// AddDomain needs a "domain". "mode" is "join" or "suggest", and "role" is what they get.
func (o Organizations) AddDomain(ctx context.Context, organization string, domain Object) (*Domain, error) {
	return read[Domain](o.auth, ctx, "POST", path("organizations", organization, "domains"), nil, domain)
}

func (o Organizations) UpdateDomain(ctx context.Context, organization, domainID string, changes Object) (*Domain, error) {
	return read[Domain](o.auth, ctx, "PATCH", path("organizations", organization, "domains", domainID), nil, changes)
}

// VerifyDomain looks for its DNS record, and fails until it's there.
func (o Organizations) VerifyDomain(ctx context.Context, organization, domainID string) (*Domain, error) {
	return read[Domain](o.auth, ctx, "POST", path("organizations", organization, "domains", domainID, "verify"), nil, nil)
}

func (o Organizations) RemoveDomain(ctx context.Context, organization, domainID string) error {
	return o.do(ctx, "DELETE", nil, organization, "domains", domainID)
}

func (o Organizations) Teams(ctx context.Context, organization string) ([]Team, error) {
	return readAll[Team](o.auth, ctx, path("organizations", organization, "teams"))
}

// CreateTeam makes a team. The slug is what tokens call it: made from the name
// if left empty, and never changed.
func (o Organizations) CreateTeam(ctx context.Context, organization, name, slug string) (*Team, error) {
	body := Object{"name": name}
	if slug != "" {
		body["slug"] = slug
	}
	return read[Team](o.auth, ctx, "POST", path("organizations", organization, "teams"), nil, body)
}

func (o Organizations) RenameTeam(ctx context.Context, organization, teamID, name string) (*Team, error) {
	return read[Team](o.auth, ctx, "PATCH", path("organizations", organization, "teams", teamID), nil, Object{"name": name})
}

// DeleteTeam leaves its people in the organization.
func (o Organizations) DeleteTeam(ctx context.Context, organization, teamID string) error {
	return o.do(ctx, "DELETE", nil, organization, "teams", teamID)
}

func (o Organizations) AddToTeam(ctx context.Context, organization, teamID, userID string) error {
	return o.do(ctx, "PUT", nil, organization, "teams", teamID, "members", userID)
}

func (o Organizations) RemoveFromTeam(ctx context.Context, organization, teamID, userID string) error {
	return o.do(ctx, "DELETE", nil, organization, "teams", teamID, "members", userID)
}
