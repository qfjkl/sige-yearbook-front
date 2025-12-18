let selectedElement = null; // Store the last clicked source element for auto-linking

// Stocke les mappages enregistrés
const savedMappings = {};
let panelIds = { source: [], target: [] };

// Initialisation de jsPlumb
jsPlumb.ready(() => {
    const container = document.getElementById('jsplumb-container');
    let isDynamicMapping = false;

    // Création de l'instance jsPlumb avec les configurations
    const instance = jsPlumb.getInstance({
        Connector: ['Bezier', { curviness: 50 }],
        Anchors: ['Right', 'Left'],
        Endpoint: ['Dot', { radius: 5 }],
        PaintStyle: { stroke: '#5c96bc', strokeWidth: 2 }, // Default color
        EndpointStyle: { fill: '#5c96bc' },
        HoverPaintStyle: { stroke: '#ff9800', strokeWidth: 3 }, // Color when hovered
        Container: container,
    });

    /**
     * Supprime une connexion
     * @param {Object} connection - La connexion jsPlumb à supprimer
     */
    function removeConnection(connection) {
        instance.deleteConnection(connection);
        console.log(`Connexion supprimée: Source(${connection.sourceId}) -> Target(${connection.targetId})`);
    }

    // Ajouter un écouteur de clic droit (contextmenu) pour supprimer une connexion
    instance.bind("contextmenu", function (conn, event) {
        event.preventDefault(); // Empêche le menu contextuel par défaut du navigateur
        if (confirm("Voulez-vous supprimer cette connexion ?")) {
            removeConnection(conn);
        }
    });

    // Ajouter un écouteur pour double-cliquer sur une connexion pour la supprimer
    instance.bind("dblclick", function (conn) {
        if (confirm("Voulez-vous supprimer cette connexion ?")) {
            removeConnection(conn);
        }
    });

    /**
     * Ajoute un nouvel élément à une liste
     * @param {string} panelId - Identifiant du panel (left-panel ou right-panel)
     * @param {string} listId - Identifiant de la liste UL cible
     * @param {string} prefix - Préfixe pour l'élément (Source ou Target)
     * @param {number} timestamp - Timestamp unique pour identifier l'élément
     * @param {string|null} value - Valeur initiale de l'élément (optionnel)
     */
    const addItem = (panelId, listId, prefix, timestamp = Date.now(), value = null) => {
        const newItem = document.createElement('li');
        const inputId = `item-${timestamp}`;
        newItem.className = 'item';
        newItem.id = `${prefix}-${timestamp}`;

        newItem.innerHTML = `
            <input type="text" value="${value ?? ''}" placeholder="${prefix} Field ${
            document.querySelectorAll(`#${listId} .item`).length + 1
        }" class="${inputId}" ${(value && panelId.includes('right'))?'readonly':''}>
            <button class="delete-btn">&times;</button>
        `;

        document.getElementById(listId).appendChild(newItem);

        // Gestion de l'autocomplétion si l'élément est un "Target"
        if (prefix === 'Target') {
            const inputElement = document.querySelector(`.${inputId}`);
            if (inputElement) {
                currentInput = inputElement;
                attachAutoComplete([inputElement]);
            } else {
                console.error('Champ de saisie introuvable pour l’autocomplétion.');
            }
            panelIds.target.push(newItem.id);
        } else {
            panelIds.source.push(newItem.id);
        }

        // Configuration des points d'attache pour jsPlumb
        instance.addEndpoint(newItem, {
            anchors: panelId === 'left-panel' ? 'Right' : 'Left',
            isSource: panelId === 'left-panel',
            isTarget: panelId === 'right-panel',
            maxConnections: -1, // Connexions illimitées
        });

        instance.draggable(newItem);

        // Suppression de l'élément avec ses connexions
        newItem.querySelector('.delete-btn').addEventListener('click', () => {
            instance.deleteConnectionsForElement(newItem);
            instance.remove(newItem);
            newItem.remove();
        });

        instance.revalidate(newItem);
        instance.repaintEverything();
        return newItem;
    };

    // Gestion des boutons d'ajout d'éléments
    document.getElementById('add-left-item').addEventListener('click', () => {
        addItem('left-panel', 'left-items', 'Source');
    });

    document.getElementById('add-right-item').addEventListener('click', () => {
        autocompleteModalInput.value = "";
        document.body.querySelectorAll('*:not(#autocompleteModal):not(#autocompleteModal *)')
            .forEach(element => element.setAttribute('inert', 'true'));
        
        addItem('right-panel', 'right-items', 'Target');
        autocompleteModal.show();

        $('#autocompleteModal').on('hidden.bs.modal', () => {
            document.body.querySelectorAll('[inert]').forEach(element => element.removeAttribute('inert'));
        });
    });

    // Affichage de la modale de mappage avec une meilleure gestion des erreurs et des conditions
    document.getElementById("showMappingModal").addEventListener("click", () => {
        try {

            instance.deleteEveryConnection();
            instance.deleteEveryEndpoint();
            document.querySelectorAll('.panel .item').forEach(el => el.remove());

            let inputValue = VAR_NAME.value.trim();
    
            if (!inputValue) {
                alert('Champ vide ! Remplissez le champ pour afficher le menu de propriétés.');
                return;
            }
    
            inputValue = inputValue.toUpperCase().replace(/^\[+|\]+$/g, '');
            
            // Insert Spinner FIRST
            let spinner = document.createElement("div");
            spinner.className = "d-flex justify-content-center map-loader";
            spinner.innerHTML = `
                <div class="spinner-border text-success" role="status">
                    <span class="visually-hidden">Loading...</span>
                </div>
            `;

            // Insert Button SEPARATELY
            let button = document.createElement("div");
            button.className = "form-check form-switch text-success";
            button.innerHTML = `
                <input class="form-check-input" type="checkbox" id="flexSwitchCheckDefault">
                <label class="form-check-label" for="flexSwitchCheckDefault">Take into account unlinked elements</label>
            `;

            let rightItems = document.getElementById('right-items');

            if (allTablesPropsWithTypes.hasOwnProperty(inputValue) && !savedMappings.hasOwnProperty(VAR_NAME.value)) {
                const [table_name, property_name] = inputValue.split(".").map(part => part.trim());
                if (!table_name || !property_name) {
                    console.warn('Format de propriété invalide.');
                    return;
                }
                
                const table_property = { [table_name]: [property_name] };
                
                rightItems.innerHTML = "";  // Clear existing content
                rightItems.appendChild(spinner); // Add Spinner Second
                
                fetch('/get_var_values', {
                    method: 'POST',
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ selectedAttributes: table_property })
                })
                .then(response => {
                    if (!response.ok) throw new Error('Erreur réseau');
                    return response.json();
                })
                .then(data => {
                    if (!Array.isArray(data)) throw new Error('Réponse invalide du serveur.');
                    
                    rightItems.appendChild(button);  
                    // Add items dynamically
                    data.forEach(val => addItem('right-panel', 'right-items', 'Target', Date.now(), val));
                    
                    // Ensure Spinner is removed correctly
                    let mapLoader = document.querySelector('.map-loader');
                    if (mapLoader) rightItems.removeChild(mapLoader);
                    
                    isDynamicMapping = true;
                    console.log("MAPPING MODAL");
                    instance.repaintEverything();
                })
                .catch(error => console.error('Erreur fetch:', error));

                console.log("CLEAR MODAL");
                mappingModal.show();
    
            } else if (savedMappings.hasOwnProperty(VAR_NAME.value)){
                isDynamicMapping = false;
                if (allTablesPropsWithTypes.hasOwnProperty(inputValue)){
                    isDynamicMapping = true;

                }
                console.log("already saved! ",VAR_NAME.value);
                loadMapping(VAR_NAME.value);
                mappingModal.show();

            } else{ // In case personnalized variable
                isDynamicMapping = false;
                console.log("personnalized variables");
                document.querySelector('.panel .form-check')?.remove();
                mappingModal.show();
            }
            
        } catch (error) {
            console.error("Erreur dans l'affichage de la modale de mappage:", error);
        }
    });
    

    // Rechargement des mappages existants
    // $('#mappingModal').on('shown.bs.modal', () => {
    //     instance.deleteEveryConnection();
    //     instance.deleteEveryEndpoint();
    //     console.log("CLEAR MODAL");
    //     // document.querySelector('.panel .form-check')?.remove();
    //     document.querySelectorAll('.panel .item').forEach(el => el.remove());

    // });

    // Gestion du redimensionnement et du défilement
    document.querySelectorAll('.panel').forEach(panel => {
        panel.addEventListener('scroll', () => instance.repaintEverything());
    });

    window.addEventListener('resize', () => instance.repaintEverything());

    // Sauvegarde des mappages
    document.getElementById('save-mapping').addEventListener('click', () => {
        try {

            if (!VAR_NAME || !VAR_NAME.value.trim()) {
                console.log("Aucune cellule n'a été sélectionné.");
                return;
            }

            if (instance.getConnections().length > 0){

                let formattedVarName = VAR_NAME.value.trim().toUpperCase().replace(/^\[+|\]+$/g, '');
                formattedVarName = `[[${formattedVarName}]]`;
                
    
                savedMappings[formattedVarName] = savedMapping();
                
                VAR_NAME.value = formattedVarName;
    
                console.log(`Mappage sauvegardé sous : ${formattedVarName}`);
            } else{
                console.log('There is no connection');
            }
            
        } catch (error) {
            console.error('Erreur lors de la sauvegarde du mappage:', error);
            // alert('Une erreur est survenue lors de la sauvegarde.');
        }
    });

    function loadMapping(mapName) {
        try {
            const mapping = savedMappings[mapName].mappingData;
            const takeIntoAccountUnlinkedElmts = savedMappings[mapName].takeIntoAccountUnlinkedElmts;
            isDynamicMapping = false;

            if (!mapping) {
                console.warn(`Aucun mappage trouvé pour : ${mapName}`);
                return;
            }
            let var_name = mapName.trim().toUpperCase().replace(/^\[+|\]+$/g, '');

            if (allTablesPropsWithTypes.hasOwnProperty(var_name)){ // Check if its a database variable
                console.log(`Is checked ? ${takeIntoAccountUnlinkedElmts}`);
                
                let button = `
                <div class="form-check form-switch text-success">
                    <input class="form-check-input" type="checkbox" id="flexSwitchCheckDefault" ${takeIntoAccountUnlinkedElmts ? "checked" : ""}>
                    <label class="form-check-label" for="flexSwitchCheckDefault">Take into account unlinked elements</label>
                </div>`;

                document.getElementById('right-items').innerHTML = button;
                isDynamicMapping = true;
                console.log(document.querySelectorAll('.form-switch').length, button);
            
            }
    
            // if (mapName === VAR_NAME.value){
            //     return;
            // } 

            // Nettoyage des connexions et éléments existants
            instance.deleteEveryConnection();
            instance.deleteEveryEndpoint();
            document.querySelectorAll('.item').forEach(el => el.remove());
    
            const elementMap = {};
            let spinner = `
            <div class="d-flex justify-content-center map-loader">
                <div class="spinner-border text-success" role="status">
                    <span class="visually-hidden">Loading...</span>
                </div>
            </div>`;
            
            document.getElementById('right-items').innerHTML += spinner;
            
            setTimeout(() => {
                mapping.forEach((link) => {
                    // Création de l'élément source si manquant
                    if (!elementMap[link.source.id]) {
                        let sourceElement = document.getElementById(link.source.id) || 
                            addItem('left-panel', 'left-items', 'Source', link.source.id.split('-')[1], link.source.value);
                        elementMap[link.source.id] = sourceElement;
                    }
                    
                    // Création de l'élément cible si manquant
                    if (!elementMap[link.target.id]) {
                        let targetElement = document.getElementById(link.target.id) || 
                            addItem('right-panel', 'right-items', 'Target', link.target.id.split('-')[1], link.target.value);
                        elementMap[link.target.id] = targetElement;
                    }
                });
                
                // Création des connexions
                mapping.forEach((link) => {
                    if (elementMap[link.source.id] && elementMap[link.target.id]) {
                        instance.connect({
                            source: link.source.id,
                            target: link.target.id,
                        });
                    } else {
                        console.error(`Échec de la recréation de la connexion : Source(${link.source.id}), Target(${link.target.id})`);
                    }
                });
                
                let mapLoader = document.querySelector('.map-loader');
            
                if (mapLoader) {
                    document.getElementById('right-items').removeChild(mapLoader);
                }

                instance.repaintEverything();
            
            }, 500);
        } catch (error) {
            console.error('Erreur lors du chargement du mappage:', error);
        }
    }


    // instance.bind('connection', info => {
    //     console.log(`Nouvelle connexion : Source(${info.sourceId}), Target(${info.targetId})`);
    // });

    /**
     * Sauvegarde les connexions actuelles
    */
    const savedMapping = () => {

        return {
            mappingData: instance.getConnections().map(connection => {
                const sourceElement = document.getElementById(connection.sourceId);
                const targetElement = document.getElementById(connection.targetId);
                return {
                    source: {
                        id: connection.sourceId,
                        value: sourceElement?.querySelector('input')?.value || null,
                        missing: !sourceElement
                    },
                    target: {
                        id: connection.targetId,
                        value: targetElement?.querySelector('input')?.value || null,
                        missing: !targetElement
                    }
                };
            }), 
            takeIntoAccountUnlinkedElmts: isDynamicMapping?document.getElementById('flexSwitchCheckDefault').checked:''
        };
    };

});
